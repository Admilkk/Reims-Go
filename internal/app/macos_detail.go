package app

import (
	"context"
	"encoding/json"

	"github.com/Nwflower/reims-go/internal/driver"
	"github.com/Nwflower/reims-go/internal/macos/reims"
	"github.com/Nwflower/reims-go/internal/vmstart"
)

// macOSDetailFromVMInfo is the native UI adapter for the built-in macOS driver.
func macOSDetailFromVMInfo(vm driver.VMInfo) (reims.VMDetail, error) {
	raw, err := json.Marshal(vm.DriverData)
	if err != nil {
		return reims.VMDetail{}, err
	}
	var detail reims.VMDetail
	if err := json.Unmarshal(raw, &detail); err != nil {
		return reims.VMDetail{}, err
	}
	detail.Name, detail.Directory, detail.State = vm.Name, vm.Directory, vm.State
	return detail, nil
}

func vmInfoFromMacOSDetail(detail reims.VMDetail) driver.VMInfo {
	raw, _ := json.Marshal(detail)
	var data map[string]any
	_ = json.Unmarshal(raw, &data)
	return driver.VMInfo{Name: detail.Name, DriverID: driver.BuiltinReimsMacOSDriverID, State: detail.State, CPUs: detail.CPUs, Memory: detail.Memory, DiskSummary: detail.Disk, DiskPath: detail.DiskPath(), Directory: detail.Directory, Network: detail.Network, SSHPort: detail.SSHPort, DriverData: data}
}

func (a *App) getVMDetailLegacy(name string, epoch uint64) (reims.VMDetail, error) {
	c, err := a.client()
	if err != nil {
		return reims.VMDetail{}, err
	}
	d, err := c.Show(context.Background(), name)
	if err != nil {
		return d, err
	}
	d.RecoveryMode = isRecoveryModeActive(d)
	a.populateGuestToolsDetail(&d, epoch)
	a.populateGuestLangDetail(&d)
	populateSuspendDetail(&d)
	populateNestedVirtDetail(&d)
	return d, nil
}

func (a *App) GetVMDetail(name string) (reims.VMDetail, error) {
	return a.getVMDetail(name, a.vmDeleteEpoch(name))
}

func (a *App) getVMDetail(name string, epoch uint64) (reims.VMDetail, error) {
	a.mu.Lock()
	svc := a.lifecycleSvc
	a.mu.Unlock()
	if svc == nil {
		return a.getVMDetailLegacy(name, epoch)
	}
	// This adapter only serves the built-in macOS driver, so resolve within it:
	// a same-named VM in another driver must not make the lookup ambiguous.
	vm, err := a.GetVMInfo(driver.BuiltinReimsMacOSDriverID, name)
	if err != nil {
		return reims.VMDetail{}, err
	}
	raw, err := json.Marshal(vm.DriverData)
	if err != nil {
		return reims.VMDetail{}, err
	}
	var d reims.VMDetail
	if err := json.Unmarshal(raw, &d); err != nil {
		return reims.VMDetail{}, err
	}
	d.Name, d.Directory, d.State = vm.Name, vm.Directory, vm.State
	d.RecoveryMode = isRecoveryModeActive(d)
	a.populateGuestToolsDetail(&d, epoch)
	a.populateGuestLangDetail(&d)
	populateSuspendDetail(&d)
	populateNestedVirtDetail(&d)
	return d, nil
}

// populateNestedVirtDetail reads the VM's nested-virtualization switch, which Reims-Go keeps
// in the VM directory rather than in the configuration reims-ctl manages.
func populateNestedVirtDetail(d *reims.VMDetail) {
	cfg, err := vmstart.ReadVMNestedVirt(d.Directory)
	d.NestedVirtInvalid = err != nil
	d.NestedVirt = cfg.Enabled
}

func populateSuspendDetail(d *reims.VMDetail) {
	if d != nil && d.State == "stopped" && reims.HasSuspendState(d.Directory) {
		d.State = "suspended"
		if info, err := reims.ReadSuspendInfo(d.Directory); err == nil {
			d.SuspendInfo = info
		}
	}
}
