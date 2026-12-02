package reims

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/Nwflower/reims-go/internal/filelock"
	"github.com/Nwflower/reims-go/internal/host"
	"github.com/Nwflower/reims-go/internal/i18n"
)

const cowImagePrefix = "cow-"
const cowImageSuffix = ".qcow2"

func (c *Client) CoWImagePath(name string) string {
	return filepath.Join(c.imagesDir, cowImagePrefix+name+cowImageSuffix)
}

// LockCoWImages serializes publishing a linked clone and modifying its backing
// disk across the desktop and CLI, including VMs sharing an in-place disk.
func (c *Client) LockCoWImages(ctx context.Context) (func(), error) {
	if c.imagesDir == "" {
		return func() {}, nil
	}
	if err := os.MkdirAll(c.imagesDir, 0o755); err != nil {
		return nil, err
	}
	return filelock.Acquire(ctx, filepath.Join(c.imagesDir, ".reims-go-cow.lock"), 0)
}

// LockDiskForWrite holds the CoW lock until the caller finishes the disk
// operation. When diskPath is empty, it looks up the VM only if clones exist.
func (c *Client) LockDiskForWrite(ctx context.Context, vmName, diskPath string) (func(), error) {
	return c.lockCoWBacking(ctx, vmName, diskPath, false)
}

func (c *Client) lockCoWBacking(ctx context.Context, vmName, diskPath string, deleting bool) (func(), error) {
	release, err := c.LockCoWImages(ctx)
	if err != nil {
		return nil, err
	}
	if err := c.checkCoWBackingDisk(ctx, vmName, diskPath, deleting); err != nil {
		release()
		return nil, err
	}
	return release, nil
}

func (c *Client) checkCoWBackingDisk(ctx context.Context, vmName, diskPath string, deleting bool) error {
	if c.imagesDir == "" {
		return nil
	}
	entries, err := os.ReadDir(c.imagesDir)
	if err != nil {
		return fmt.Errorf("list CoW disks: %w", err)
	}
	var basePath string
	var vmDir string
	var resolvedDir string
	var baseInfo os.FileInfo
	for _, entry := range entries {
		name := strings.ToLower(entry.Name())
		if entry.IsDir() || !strings.HasPrefix(name, cowImagePrefix) || !strings.HasSuffix(name, cowImageSuffix) {
			continue
		}
		overlay := filepath.Join(c.imagesDir, entry.Name())
		parent, hasBacking, err := host.ReadQCOW2BackingPath(overlay)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return fmt.Errorf("inspect CoW backing file %s: %w", overlay, err)
		}
		if !hasBacking {
			continue
		}
		if basePath == "" && vmDir == "" {
			if diskPath == "" {
				detail, showErr := c.Show(ctx, vmName)
				if showErr != nil && !deleting {
					return showErr
				}
				diskPath = detail.DiskPath()
			}
			if diskPath == "" && deleting {
				// reims-ctl can remove the registered directory even if vm.toml cannot be read.
				vmDir, err = c.registeredVMDirectory(ctx, vmName)
				if err != nil {
					return err
				}
				resolvedDir, _ = filepath.EvalSymlinks(vmDir)
			} else {
				if diskPath == "" {
					return fmt.Errorf("cannot determine the disk for %s", vmName)
				}
				basePath, err = filepath.Abs(diskPath)
				if err != nil {
					return err
				}
				baseInfo, err = os.Stat(basePath)
				if err != nil && !errors.Is(err, os.ErrNotExist) {
					return err
				}
			}
		}
		parentPath, err := filepath.Abs(parent)
		if err != nil {
			return err
		}
		same := basePath == parentPath || (runtime.GOOS == "windows" && strings.EqualFold(basePath, parentPath))
		if vmDir != "" {
			same = pathInDirectory(vmDir, parentPath)
			if !same && resolvedDir != "" {
				if resolvedParent, err := filepath.EvalSymlinks(parentPath); err == nil {
					same = pathInDirectory(resolvedDir, resolvedParent)
				}
			}
		} else if !same && baseInfo != nil {
			if parentInfo, err := os.Stat(parentPath); err == nil {
				same = os.SameFile(baseInfo, parentInfo)
			}
		}
		if same {
			cloneName := entry.Name()[len(cowImagePrefix) : len(entry.Name())-len(cowImageSuffix)]
			if vmDir != "" {
				basePath = parentPath
			}
			return i18n.NewCodedError(c.Locale, "E_COW_BACKING_IN_USE", "err.clone.backing_in_use",
				i18n.Vars{"clone": cloneName}, fmt.Errorf("backing disk %s is used by %s", basePath, overlay))
		}
	}
	return nil
}

func (c *Client) registeredVMDirectory(ctx context.Context, name string) (string, error) {
	vms, err := c.List(ctx)
	if err != nil {
		return "", err
	}
	for _, vm := range vms {
		if vm.Name == name && vm.Dir != "" {
			return filepath.Abs(vm.Dir)
		}
	}
	return "", fmt.Errorf("cannot determine the registered directory for %s", name)
}

func pathInDirectory(dir, path string) bool {
	relative, err := filepath.Rel(dir, path)
	return err == nil && filepath.IsLocal(relative)
}
