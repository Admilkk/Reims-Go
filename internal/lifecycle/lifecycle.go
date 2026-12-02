// Package lifecycle provides the single driver-routed VM lifecycle used by GUI and CLI.
package lifecycle

import (
	"context"
	"fmt"
	"io"

	"github.com/Nwflower/reims-go/internal/driver"
	"github.com/Nwflower/reims-go/internal/plugin"
)

type PayloadFn func(context.Context, driver.Driver, driver.VMInfo, plugin.BeforeStartPayload) (plugin.BeforeStartPayload, error)

type Service struct {
	reg       *plugin.Registry
	router    *driver.Router
	payloadFn PayloadFn
}

func New(reg *plugin.Registry, router *driver.Router, payloadFn PayloadFn) *Service {
	return &Service{reg: reg, router: router, payloadFn: payloadFn}
}

func (s *Service) List(ctx context.Context) ([]driver.VMInfo, error) { return s.router.ListAllVMs(ctx) }

func (s *Service) Resolve(ctx context.Context, driverID, name string) (driver.Driver, driver.VMInfo, error) {
	if driverID != "" {
		return s.router.ResolveRef(ctx, driver.NewVMRef(driverID, name))
	}
	return s.router.ResolveVM(ctx, name)
}

// ResolveForDelete also finds registered macOS VMs whose configuration cannot be loaded.
func (s *Service) ResolveForDelete(ctx context.Context, driverID, name string) (driver.Driver, driver.VMInfo, error) {
	d, vm, err := s.Resolve(ctx, driverID, name)
	if err == nil || driverID == "" {
		return d, vm, err
	}
	ref := driver.NewVMRef(driverID, name)
	if ref.DriverID != driver.BuiltinReimsMacOSDriverID {
		return d, vm, err
	}
	macOS, driverErr := s.router.DriverByID(ref.DriverID)
	if driverErr != nil {
		return d, vm, err
	}
	listed, listErr := macOS.List(ctx)
	if listErr != nil {
		return d, vm, err
	}
	for _, item := range listed {
		if item.Name == ref.Name && item.State == "broken" {
			item.DriverID = macOS.ID()
			return macOS, item, nil
		}
	}
	return d, vm, err
}

func defaultPayload(d driver.Driver, vm driver.VMInfo) plugin.BeforeStartPayload {
	p := plugin.BeforeStartPayload{VMName: vm.Name, VMDir: vm.Directory, DriverID: d.ID(),
		RuntimeKind: d.RuntimeKind(), VMCaps: d.Capabilities(), State: vm.State}
	if vm.DriverData != nil {
		p.ExtraArgs, _ = vm.DriverData["extra_args"].(string)
		p.HasInstaller, _ = vm.DriverData["has_installer"].(bool)
		p.InstallerPath, _ = vm.DriverData["installer_path"].(string)
	}
	return p
}

func (s *Service) Set(ctx context.Context, ref driver.VMRef, changes map[string]any, stdout, stderr io.Writer) error {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return err
	}
	req := driver.SetRequest{Name: vm.Name, Changes: changes}
	if issues := d.ValidateSet(ctx, req); len(issues) > 0 {
		return fmt.Errorf("%s", issues[0].Message)
	}
	return d.Set(ctx, req, stdout, stderr)
}

func (s *Service) Start(ctx context.Context, ref driver.VMRef, stdout, stderr io.Writer) (driver.StartResult, error) {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return driver.StartResult{}, err
	}
	ref = vm.Ref()
	payload := defaultPayload(d, vm)
	if s.payloadFn != nil {
		var payloadErr error
		payload, payloadErr = s.payloadFn(ctx, d, vm, payload)
		if payloadErr != nil {
			return driver.StartResult{}, payloadErr
		}
	}
	var intents []plugin.StartIntent
	var active map[string]bool
	if s.reg != nil {
		active = s.reg.ActivePluginIDs()
		intents, err = s.reg.Hooks().DispatchBeforeStart(ctx, payload)
		if err != nil {
			return driver.StartResult{}, err
		}
	}
	result, err := d.Start(ctx, driver.StartRequest{Ref: ref, Intents: intents, ActivePlugins: active, Stdout: stdout, Stderr: stderr})
	if err != nil {
		return driver.StartResult{}, err
	}
	if s.reg != nil {
		ev := plugin.VMEventPayload{VMName: ref.Name, VMDir: vm.Directory, DriverID: ref.DriverID}
		for _, action := range result.PostStart {
			if action.Kind == "qmp.watch_cold_reboot" {
				ev.QMPAddr, _ = action.Params["qmp_addr"].(string)
			}
		}
		s.reg.Hooks().DispatchObserve(plugin.EventVMAfterStart, ev)
	}
	return result, nil
}

func (s *Service) StartNamed(ctx context.Context, driverID, name string, stdout, stderr io.Writer) (driver.StartResult, error) {
	return s.Start(ctx, driver.VMRef{DriverID: driverID, Name: name}, stdout, stderr)
}

func (s *Service) InvokeAction(ctx context.Context, ref driver.VMRef, action string, params map[string]any) (any, error) {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return nil, err
	}
	actions, ok := d.(driver.ActionDriver)
	if !ok {
		return nil, fmt.Errorf("driver %q does not support action %q", d.ID(), action)
	}
	return actions.InvokeAction(ctx, vm.Name, action, params)
}

func (s *Service) ReadLogs(ctx context.Context, ref driver.VMRef, serial bool) (string, error) {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return "", err
	}
	logs, ok := d.(driver.LogDriver)
	if !ok {
		return "", fmt.Errorf("driver %q does not expose VM logs", d.ID())
	}
	return logs.ReadLogs(ctx, vm.Name, serial)
}

func (s *Service) Delete(ctx context.Context, ref driver.VMRef, keepFiles bool, stdout, stderr io.Writer) error {
	d, vm, err := s.ResolveForDelete(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return err
	}
	if err := d.Delete(ctx, vm.Name, keepFiles, stdout, stderr); err != nil {
		return err
	}
	if s.reg != nil {
		s.reg.Hooks().DispatchObserve(plugin.EventVMDeleted, plugin.VMEventPayload{VMName: vm.Name, VMDir: vm.Directory, DriverID: d.ID()})
	}
	return nil
}

func (s *Service) Stop(ctx context.Context, ref driver.VMRef, force bool, stdout, stderr io.Writer) error {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return err
	}
	if s.reg != nil {
		s.reg.Hooks().DispatchObserve(plugin.EventVMBeforeStop, plugin.VMEventPayload{VMName: vm.Name, VMDir: vm.Directory, DriverID: d.ID()})
	}
	if err := d.Stop(ctx, ref.Name, force, stdout, stderr); err != nil {
		return err
	}
	if s.reg != nil {
		s.reg.Hooks().DispatchObserve(plugin.EventVMAfterStop, plugin.VMEventPayload{VMName: vm.Name, VMDir: vm.Directory, DriverID: d.ID()})
	}
	return nil
}

func (s *Service) Suspend(ctx context.Context, ref driver.VMRef, progress func(driver.SuspendProgress), stdout, stderr io.Writer) (driver.SuspendResult, error) {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return driver.SuspendResult{}, err
	}
	sd, ok := d.(driver.SuspendDriver)
	if !ok {
		return driver.SuspendResult{}, fmt.Errorf("driver %q does not support suspend", d.ID())
	}
	ref = vm.Ref()
	ev := plugin.VMEventPayload{VMName: ref.Name, VMDir: vm.Directory, DriverID: ref.DriverID}
	if s.reg != nil {
		s.reg.Hooks().DispatchObserve(plugin.EventVMBeforeStop, ev)
	}
	res, err := sd.Suspend(ctx, driver.SuspendRequest{Ref: ref, Progress: progress, Stdout: stdout, Stderr: stderr})
	if err != nil {
		return driver.SuspendResult{}, err
	}
	if s.reg != nil {
		s.reg.Hooks().DispatchObserve(plugin.EventVMAfterStop, ev)
	}
	return res, nil
}

func (s *Service) Resume(ctx context.Context, ref driver.VMRef, extraEnv []string, stdout, stderr io.Writer) (driver.StartResult, error) {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return driver.StartResult{}, err
	}
	sd, ok := d.(driver.SuspendDriver)
	if !ok {
		return driver.StartResult{}, fmt.Errorf("driver %q does not support resume", d.ID())
	}
	ref = vm.Ref()
	result, err := sd.Resume(ctx, driver.ResumeRequest{Ref: ref, ExtraEnv: extraEnv, Stdout: stdout, Stderr: stderr})
	if err != nil {
		return driver.StartResult{}, err
	}
	if s.reg != nil {
		ev := plugin.VMEventPayload{VMName: ref.Name, VMDir: vm.Directory, DriverID: ref.DriverID}
		for _, action := range result.PostStart {
			if action.Kind == "qmp.watch_cold_reboot" {
				ev.QMPAddr, _ = action.Params["qmp_addr"].(string)
			}
		}
		s.reg.Hooks().DispatchObserve(plugin.EventVMAfterStart, ev)
	}
	return result, nil
}

func (s *Service) DiscardSuspend(ctx context.Context, ref driver.VMRef) error {
	d, vm, err := s.Resolve(ctx, ref.DriverID, ref.Name)
	if err != nil {
		return err
	}
	sd, ok := d.(driver.SuspendDriver)
	if !ok {
		return fmt.Errorf("driver %q does not support suspend", d.ID())
	}
	return sd.DiscardSuspend(ctx, vm.Name)
}
