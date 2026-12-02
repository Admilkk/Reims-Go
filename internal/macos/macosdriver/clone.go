package macosdriver

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/Nwflower/reims-go/internal/driver"
	"github.com/Nwflower/reims-go/internal/host"
	"github.com/Nwflower/reims-go/internal/i18n"
	"github.com/Nwflower/reims-go/internal/macos/reims"
	"github.com/Nwflower/reims-go/internal/macos/startprep"
	rt "github.com/Nwflower/reims-go/internal/runtime"
	"github.com/Nwflower/reims-go/internal/vmstart"
)

var _ driver.CloneDriver = (*ReimsMacOSDriver)(nil)

func readVMMacOS(dir string) string {
	raw, err := os.ReadFile(filepath.Join(dir, ".reims-go-macos"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

func writeVMMacOS(dir, release string) error {
	release = strings.TrimSpace(strings.NewReplacer("\r", "", "\n", "").Replace(release))
	if dir == "" || release == "" {
		return nil
	}
	return os.WriteFile(filepath.Join(dir, ".reims-go-macos"), []byte(release+"\n"), 0o644)
}

func (d *ReimsMacOSDriver) CloneCoW(ctx context.Context, sourceName, cloneName string, stdout, stderr io.Writer) error {
	c, active, err := d.startClient()
	if err != nil {
		return err
	}
	cfg := d.getConfig()
	cloneName = strings.TrimSpace(cloneName)
	if cloneName == "" {
		return fmt.Errorf("clone name is required")
	}
	if strings.EqualFold(sourceName, cloneName) {
		return fmt.Errorf("clone name must differ from source")
	}
	src, release, err := startprep.LockVM(ctx, c, sourceName)
	if err != nil {
		return err
	}
	defer release()
	releaseImages, err := c.LockCoWImages(ctx)
	if err != nil {
		return err
	}
	defer releaseImages()
	src, err = c.Show(ctx, sourceName)
	if err != nil {
		return err
	}
	if vmRunning(ctx, c, sourceName, src) {
		return fmt.Errorf("stop %s before cloning it", sourceName)
	}
	if reims.HasSuspendState(src.Directory) {
		return i18n.NewCodedError(c.Locale, "E_VM_CLONE_SUSPENDED", "err.suspend.action_blocked", i18n.Vars{"name": sourceName}, nil)
	}
	if src.HasInstaller {
		return fmt.Errorf("exit recovery mode before cloning %s", sourceName)
	}
	srcDisk := src.DiskPath()
	if srcDisk == "" {
		return fmt.Errorf("VM %s has no disk path", sourceName)
	}
	if _, err := os.Stat(srcDisk); err != nil {
		return fmt.Errorf("source disk %s: %w", srcDisk, err)
	}
	rep := host.Inspect(cfg.DataRoot)
	for _, issue := range reims.ValidateCreateLocalized(reims.CreateOpts{Name: cloneName, CPUs: max(src.CPUs, 1), Memory: src.Memory}, rep, cfg.Locale) {
		if issue.Field == "name" {
			return fmt.Errorf("invalid clone name %q: %s", cloneName, issue.Message)
		}
	}
	if existing, err := c.List(ctx); err == nil {
		for _, vm := range existing {
			if strings.EqualFold(vm.Name, cloneName) {
				return fmt.Errorf("VM name %q is already taken", cloneName)
			}
		}
	}
	overlayPath := c.CoWImagePath(cloneName)
	if _, err := os.Lstat(overlayPath); err == nil {
		return fmt.Errorf("clone overlay already exists: %s", overlayPath)
	} else if !os.IsNotExist(err) {
		return err
	}
	env := rt.BuildChildEnv(&cfg, active)
	_, _ = fmt.Fprintf(stdout, "Creating CoW overlay for %s backed by %s...\n", cloneName, filepath.Base(srcDisk))
	if err := reims.CreateCoWOverlay(ctx, active.QemuImgPath(), env, srcDisk, overlayPath, stdout, stderr); err != nil {
		return err
	}
	audio, network, logs, capture := src.Audio, src.Network, src.Logs, src.Capture
	createOpts := reims.CreateOpts{Name: cloneName, SourceMode: "disk", Disk: overlayPath, DiskMode: "in-place", DiskController: src.DiskController, CPUs: src.CPUs, Memory: src.Memory, Graphics: src.Graphics, GPU: src.GPU, Resolution: src.Resolution, Displays: src.Displays, Capture: &capture, Audio: &audio, Network: &network, Logs: &logs, Start: false}
	if err := c.Create(ctx, createOpts, stdout, stderr); err != nil {
		_ = os.Remove(overlayPath)
		return err
	}
	if postSet, ok := reims.PostCreateSetOpts(createOpts); ok {
		if err := c.Set(ctx, postSet, stdout, stderr); err != nil {
			_, _ = fmt.Fprintf(stdout, "Warning: could not apply clone settings: %v\n", err)
		}
	}
	cloned, err := c.Show(ctx, cloneName)
	if err != nil {
		return err
	}
	if err := driver.WriteOwnerDriver(cloned.Directory, d.ID()); err != nil {
		return err
	}
	if src.GuestLang != "" {
		prep, prepErr := startprep.New(cfg, func(line string) { _, _ = fmt.Fprintln(stdout, line) })
		if prepErr == nil {
			prepErr = prep.ApplyGuestLang(ctx, cloned.Directory, src.GuestLang, false)
		}
		if prepErr != nil {
			_, _ = fmt.Fprintf(stdout, "Warning: could not apply clone language (%s): %v\n", src.GuestLang, prepErr)
		}
	}
	if err := writeVMMacOS(cloned.Directory, readVMMacOS(src.Directory)); err != nil {
		_, _ = fmt.Fprintf(stdout, "Warning: could not copy macOS release: %v\n", err)
	}
	if vmstart.HasSavedVMAffinity(src.Directory) {
		if _, err := vmstart.SaveVMAffinity(cloned.Directory, vmstart.ReadVMAffinity(src.Directory), rep.LogicalCPUs); err != nil {
			_, _ = fmt.Fprintf(stdout, "Warning: could not copy CPU affinity setting: %v\n", err)
		}
	}
	_, _ = fmt.Fprintf(stdout, "CoW clone %s ready (backing image %s untouched)\n", cloneName, srcDisk)
	return nil
}
