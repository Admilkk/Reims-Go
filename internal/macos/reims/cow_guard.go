package reims

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/Nwflower/reims-go/internal/config"
	"github.com/Nwflower/reims-go/internal/driver"
	"github.com/Nwflower/reims-go/internal/filelock"
	"github.com/Nwflower/reims-go/internal/host"
	"github.com/Nwflower/reims-go/internal/i18n"
)

const cowImagePrefix = "cow-"
const cowImageSuffix = ".qcow2"
const cowDiskMarker = ".reims-go-cow-disk"

func (c *Client) CoWImagePath(name string) string {
	return filepath.Join(c.imagesDir, cowImagePrefix+name+cowImageSuffix)
}

func (c *Client) NewCoWImagePath(name string) (string, error) {
	path := c.CoWImagePath(name)
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return path, nil
	} else if err != nil {
		return "", err
	}
	// Older builds left this path behind. Preserve it and give the new
	// clone a distinct disk, since the old file may still be useful.
	return c.CoWImagePath(name + "-" + rand.Text()), nil
}

func (c *Client) lockCoWRegistry(ctx context.Context) (func(), error) {
	if err := os.MkdirAll(c.imagesDir, 0o755); err != nil {
		return nil, err
	}
	wait, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	release, err := filelock.Acquire(wait, filepath.Join(c.imagesDir, ".reims-go-cow.lock"), 0)
	if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
		return nil, i18n.NewCodedError(c.Locale, "E_COW_REGISTRY_BUSY", "err.clone.registry_busy", nil, err)
	}
	return release, err
}

// LockCoWDisks holds cross-process locks for specific disks. The path key
// survives file replacement, while the file ID also unifies hard-linked disks.
func (c *Client) LockCoWDisks(ctx context.Context, paths ...string) (func(), error) {
	if c.imagesDir == "" {
		return func() {}, nil
	}
	lockDir := filepath.Join(c.imagesDir, ".reims-go-disk-locks")
	if err := os.MkdirAll(lockDir, 0o755); err != nil {
		return nil, err
	}
	var keys []string
	for _, path := range paths {
		if path == "" {
			continue
		}
		path = absoluteDiskPath(path)
		keys = append(keys, fmt.Sprintf("path-%x", sha256.Sum256([]byte(diskPathKey(path)))))
		if info, err := os.Stat(path); err == nil {
			volume, id, err := mediaFileID(path, info)
			if err != nil {
				return nil, err
			}
			keys = append(keys, fmt.Sprintf("file-%x-%x", volume, id))
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}

	slices.Sort(keys)
	var held []func()
	release := func() {
		for _, unlock := range slices.Backward(held) {
			unlock()
		}
	}
	wait, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	for _, key := range slices.Compact(keys) {
		unlock, err := filelock.Acquire(wait, filepath.Join(lockDir, key), 0)
		if err != nil {
			release()
			if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
				return nil, i18n.NewCodedError(c.Locale, "E_COW_DISK_BUSY", "err.clone.disk_busy", nil, err)
			}
			return nil, err
		}
		held = append(held, unlock)
	}
	return release, nil
}

func (c *Client) LockDiskForWrite(ctx context.Context, vmName, diskPath string) (func(), error) {
	if c.imagesDir == "" {
		return func() {}, nil
	}
	if diskPath == "" {
		vms, err := readRegisteredVMs(c.registryDir)
		if err != nil {
			return nil, err
		}
		vm := findRegisteredVM(vms, vmName)
		if vm.Directory == "" {
			return nil, fmt.Errorf("no VM named %s", vmName)
		}
		diskPath, err = vmSystemDisk(vm.Directory)
		if err != nil {
			return nil, err
		}
	}
	release, err := c.LockCoWDisks(ctx, diskPath)
	if err != nil {
		return nil, err
	}
	registry, err := c.lockCoWRegistry(ctx)
	if err != nil {
		release()
		return nil, err
	}
	needle := newDiskMatch(diskPath)
	vms, err := readRegisteredVMs(c.registryDir)
	if err == nil {
		err = c.checkCoWBackingUse(vms, "", needle.matches)
	}
	registry()
	if err != nil {
		release()
		return nil, err
	}
	return release, nil
}

func findRegisteredVM(vms []driver.VMInfo, name string) driver.VMInfo {
	for _, vm := range vms {
		if vm.Name == name {
			return vm
		}
	}
	return driver.VMInfo{}
}

// CheckCoWCloneSource refreshes the inventory while the caller holds the
// source disk lock, including running VMs that opened it under another name.
func (c *Client) CheckCoWCloneSource(ctx context.Context, sourceName, diskPath, cloneName string) error {
	vms, err := c.List(ctx)
	if err != nil {
		return err
	}
	return c.checkCoWCloneSource(vms, sourceName, diskPath, cloneName)
}

func (c *Client) checkCoWCloneSource(vms []VMListItem, sourceName, diskPath, cloneName string) error {
	sourceFound := false
	needle := newDiskMatch(diskPath)
	for _, vm := range vms {
		if strings.EqualFold(vm.Name, cloneName) {
			return fmt.Errorf("VM name %q is already taken", cloneName)
		}
		if vm.Name == sourceName {
			if current, err := vmSystemDisk(vm.Dir); err != nil || !needle.matches(current) || vm.State == "broken" {
				return fmt.Errorf("source VM %s changed while waiting for its disk", sourceName)
			}
			sourceFound = true
			if vm.State == "running" || vm.PID != nil {
				return fmt.Errorf("stop %s before cloning it", sourceName)
			}
		} else if vm.State == "running" || vm.PID != nil {
			if needle.matches(c.registeredDisk(driver.VMInfo{Name: vm.Name, Directory: vm.Dir})) {
				return i18n.NewCodedError(c.Locale, "E_COW_DISK_RUNNING", "err.clone.disk_running", i18n.Vars{"name": vm.Name}, nil)
			}
		}
	}
	if !sourceFound {
		return fmt.Errorf("no VM named %s", sourceName)
	}
	return nil
}

// RegisterCoWClone publishes an already-created overlay. The caller holds the
// source and overlay disk locks until registration completes.
func (c *Client) RegisterCoWClone(ctx context.Context, o CreateOpts, stdout, stderr io.Writer) error {
	args, err := BuildCreateArgs(o)
	if err != nil {
		return err
	}
	release, err := c.lockCoWRegistry(ctx)
	if err != nil {
		return err
	}
	defer release()
	createErr := c.run(ctx, stdout, stderr, args...)
	vms, inventoryErr := readRegisteredVMs(c.registryDir)
	if createErr != nil {
		// A failed child process may already have registered the clone.
		disk := newDiskMatch(o.Disk)
		if inventoryErr == nil && !c.hasOtherDiskOwner(vms, "", disk) &&
			c.checkCoWBackingUse(vms, "", disk.matches) == nil {
			_ = os.Remove(o.Disk)
		}
		return createErr
	}
	if vm := findRegisteredVM(vms, o.Name); vm.Directory != "" {
		if err := os.WriteFile(filepath.Join(vm.Directory, cowDiskMarker), []byte(filepath.Base(o.Disk)), 0o644); err != nil && stderr != nil {
			_, _ = fmt.Fprintf(stderr, "Warning: could not record the clone disk: %v\n", err)
		}
	}
	return nil
}

func (c *Client) createWithDisk(ctx context.Context, o CreateOpts, args []string, stdout, stderr io.Writer) error {
	disk := absoluteDiskPath(config.ExpandHomePath(o.Disk))
	paths := []string{disk}
	if err := visitDiskBackings(disk, func(parent string) bool {
		paths = append(paths, parent)
		return false
	}); err != nil {
		return err
	}
	release, err := c.LockCoWDisks(ctx, paths...)
	if err != nil {
		return err
	}
	defer release()

	switch o.DiskMode {
	case "in-place", "inplace", "link":
	default:
		// reims-ctl may copy a large image. Its source and backing files are
		// locked above, so the shared registry lock need not cover the copy.
		return c.run(ctx, stdout, stderr, args...)
	}
	registry, err := c.lockCoWRegistry(ctx)
	if err != nil {
		return err
	}
	defer registry()
	if o.Start {
		vms, err := readRegisteredVMs(c.registryDir)
		if err != nil {
			return err
		}
		if err := c.checkCoWBackingUse(vms, "", newDiskMatch(disk).matches); err != nil {
			return err
		}
	}
	return c.run(ctx, stdout, stderr, args...)
}

func (c *Client) deleteWithCoW(ctx context.Context, name string, keepFiles bool, removeVM func() error) error {
	if keepFiles {
		registry, err := c.lockCoWRegistry(ctx)
		if err != nil {
			return err
		}
		defer registry()
		return removeVM()
	}

	vms, err := readRegisteredVMs(c.registryDir)
	if err != nil {
		return err
	}
	vm := findRegisteredVM(vms, name)
	disk, managedPath := c.deletionDisk(vm)
	release, err := c.LockCoWDisks(ctx, disk)
	if err != nil {
		return err
	}
	defer release()

	registry, err := c.lockCoWRegistry(ctx)
	if err != nil {
		return err
	}
	defer registry()
	vms, err = readRegisteredVMs(c.registryDir)
	if err != nil {
		return err
	}
	current := findRegisteredVM(vms, name)
	if vm.Directory != current.Directory {
		return fmt.Errorf("VM %s changed while waiting to delete it", name)
	}
	if vm.Directory == "" {
		return removeVM()
	}
	if currentDisk, currentManaged := c.deletionDisk(current); currentDisk != disk || currentManaged != managedPath {
		return fmt.Errorf("VM %s changed its disk while waiting to delete it", name)
	}

	// The upstream tool only removes a directory containing vm.toml. A
	// broken (but present) config still needs a directory containment check.
	_, cfgErr := os.Stat(filepath.Join(vm.Directory, "vm.toml"))
	if cfgErr != nil && !errors.Is(cfgErr, os.ErrNotExist) {
		return cfgErr
	}
	overlay := newDiskMatch(managedPath)
	vmDir := absoluteDiskPath(vm.Directory)
	match := func(path string) bool {
		return overlay.matches(path) || (cfgErr == nil &&
			(pathInDirectory(vm.Directory, path) || pathInDirectory(vmDir, absoluteDiskPath(path))))
	}
	if err := c.checkCoWBackingUse(vms, name, match); err != nil {
		return err
	}
	if err := removeVM(); err != nil {
		return err
	}

	if managedPath != "" && !c.hasOtherDiskOwner(vms, name, overlay) {
		if err := os.Remove(managedPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("remove clone disk %s: %w", managedPath, err)
		}
	}
	return nil
}

func (c *Client) deletionDisk(vm driver.VMInfo) (disk, managedPath string) {
	if vm.Directory == "" {
		return "", ""
	}
	if disk, err := vmSystemDisk(vm.Directory); err == nil {
		return disk, c.managedCloneDisk(vm.Name, disk)
	}
	path := c.recordedCloneDisk(vm)
	return path, path
}

func (c *Client) recordedCloneDisk(vm driver.VMInfo) string {
	raw, err := os.ReadFile(filepath.Join(vm.Directory, cowDiskMarker))
	if err != nil {
		return ""
	}
	base := string(raw)
	if filepath.Base(base) != base {
		return ""
	}
	return c.managedCloneDisk(vm.Name, filepath.Join(c.imagesDir, base))
}

func (c *Client) managedCloneDisk(name, disk string) string {
	if name == "" || disk == "" {
		return ""
	}
	base := cowImagePrefix + name
	file := filepath.Base(disk)
	validName := sameDiskPath(file, base+cowImageSuffix)
	if !validName && len(file) == len(base)+1+26+len(cowImageSuffix) &&
		sameDiskPath(file[:len(base)+1], base+"-") &&
		sameDiskPath(file[len(file)-len(cowImageSuffix):], cowImageSuffix) {
		random := strings.ToUpper(file[len(base)+1 : len(file)-len(cowImageSuffix)])
		validName = strings.Trim(random, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") == ""
	}
	if !validName || !sameDiskPath(absoluteDiskPath(filepath.Dir(disk)), absoluteDiskPath(c.imagesDir)) {
		return ""
	}
	if info, err := os.Lstat(disk); err != nil || !info.Mode().IsRegular() {
		return ""
	}
	if _, linked, err := host.ReadQCOW2BackingPath(disk); err != nil || !linked {
		return ""
	}
	return disk
}

func (c *Client) registeredDisk(vm driver.VMInfo) string {
	if disk, err := vmSystemDisk(vm.Directory); err == nil {
		return disk
	}
	if disk := c.recordedCloneDisk(vm); disk != "" {
		return disk
	}
	// Older managed clones use this name even when their vm.toml breaks.
	return c.CoWImagePath(vm.Name)
}

func (c *Client) hasOtherDiskOwner(vms []driver.VMInfo, owner string, disk diskMatch) bool {
	for _, vm := range vms {
		if vm.Name != owner && disk.matches(c.registeredDisk(vm)) {
			return true
		}
	}
	return false
}

func (c *Client) checkCoWBackingUse(vms []driver.VMInfo, excludeVM string, matches func(string) bool) error {
	for _, vm := range vms {
		if vm.Name == excludeVM {
			continue
		}
		disk := c.registeredDisk(vm)
		var used string
		if err := visitDiskBackings(disk, func(parent string) bool {
			if matches(parent) {
				used = parent
				return true
			}
			return false
		}); err != nil {
			return err
		}
		if used != "" {
			return i18n.NewCodedError(c.Locale, "E_COW_BACKING_IN_USE", "err.clone.backing_in_use",
				i18n.Vars{"clone": vm.Name}, fmt.Errorf("backing disk %s is used by %s", used, disk))
		}
	}
	return nil
}

func visitDiskBackings(disk string, visit func(string) bool) error {
	seen := make(map[string]bool)
	for disk != "" {
		key := diskPathKey(absoluteDiskPath(disk))
		if seen[key] {
			return nil
		}
		seen[key] = true
		parent, linked, err := host.ReadQCOW2BackingPath(disk)
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, io.EOF) ||
			errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, os.ErrInvalid) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("inspect CoW backing file %s: %w", disk, err)
		}
		if !linked || visit(parent) {
			return nil
		}
		disk = parent
	}
	return nil
}

type diskMatch struct {
	path string
	info os.FileInfo
}

func newDiskMatch(path string) diskMatch {
	if path == "" {
		return diskMatch{}
	}
	path = absoluteDiskPath(path)
	info, _ := os.Stat(path)
	return diskMatch{path: path, info: info}
}

func (d diskMatch) matches(path string) bool {
	if d.path == "" || path == "" {
		return false
	}
	path = absoluteDiskPath(path)
	if sameDiskPath(d.path, path) {
		return true
	}
	if d.info != nil {
		if info, err := os.Stat(path); err == nil {
			return os.SameFile(d.info, info)
		}
	}
	return false
}

func absoluteDiskPath(path string) string {
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	return path
}

func diskPathKey(path string) string {
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
		if path, ok := strings.CutPrefix(path, `\\?\unc\`); ok {
			return `\\` + path
		}
		return strings.TrimPrefix(path, `\\?\`)
	}
	return path
}

func sameDiskPath(a, b string) bool {
	return diskPathKey(a) == diskPathKey(b)
}

func pathInDirectory(dir, path string) bool {
	relative, err := filepath.Rel(diskPathKey(dir), diskPathKey(path))
	return err == nil && filepath.IsLocal(relative)
}
