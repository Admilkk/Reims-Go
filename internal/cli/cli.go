package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/Nwflower/reims-go/internal/config"
	"github.com/Nwflower/reims-go/internal/dataroot"
	"github.com/Nwflower/reims-go/internal/driver"
	"github.com/Nwflower/reims-go/internal/host"
	"github.com/Nwflower/reims-go/internal/i18n"
	"github.com/Nwflower/reims-go/internal/lifecycle"
	"github.com/Nwflower/reims-go/internal/plugin"
	rt "github.com/Nwflower/reims-go/internal/runtime"
	"github.com/Nwflower/reims-go/internal/version"
)

// Package cli is reims-go's command-line mode. The single reims-go.exe opens
// the desktop window when started without a command and runs this package
// when given one (see main.go); both share the internal/ packages.

// Main runs one command and returns the process exit code.
func Main(args []string) int {
	i18n.SetDetailRedactor(host.RedactText)
	loc, err := run(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %s\n", i18n.FormatCLIError(loc, err))
		return 1
	}
	return 0
}

// IsCommand reports whether args ask for command-line mode rather than the
// desktop window: anything except no arguments or the window's own flags.
func IsCommand(args []string) bool {
	_, isWindow := ParseWindowArgs(args)
	return !isWindow
}

func run(args []string) (i18n.Locale, error) {
	fs := flag.NewFlagSet("reims-go", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	langFlag := fs.String("lang", "", "UI/CLI language: auto | zh-CN | en-US | <BCP-47> | en-XA")
	dataRootFlag := fs.String("data-root", "", "Override reims-go data root directory")
	helpFlag := fs.Bool("help", false, "Show CLI usage")
	hFlag := fs.Bool("h", false, "Show CLI usage")
	if err := fs.Parse(args); err != nil {
		return i18n.Detect(), err
	}

	cfgPath := ""
	if *dataRootFlag != "" {
		cfgPath = filepath.Join(*dataRootFlag, "reims-go.json")
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		return i18n.Detect(), err
	}
	if *dataRootFlag != "" {
		cfg.DataRoot = *dataRootFlag
	}
	// Same check and upgrade the GUI runs on startup (internal/dataroot).
	root := dataroot.Open(cfg.DataRoot, version.Version)
	// Load enabled static language packs from <DataRoot>/plugins before resolving
	// effective locale so "auto" and custom --lang tags (e.g. ja-JP, zh-TW) work in CLI.
	plugin.LoadStaticLocalePacks(cfg.DataRoot)

	if *langFlag != "" {
		cfg.Locale = i18n.ParsePreference(*langFlag)
	}
	loc := i18n.EffectiveLocale(cfg.Locale)
	cfg.Locale = loc

	rest := fs.Args()
	if len(rest) == 0 || *helpFlag || *hFlag {
		printUsage(loc)
		return loc, nil
	}
	// A folder open read-only (written by a newer release, damaged version
	// record, failed upgrade) only serves commands that never write to it.
	if root.ReadOnly && !readOnlySafeCommand(rest[0]) {
		return loc, dataroot.Error(loc, root)
	}

	switch rest[0] {
	case "doctor":
		return loc, cmdDoctor(cfg, loc, rest[1:])
	case "runtime":
		return loc, cmdRuntime(cfg, loc, rest[1:])
	case "vm":
		return loc, cmdVM(cfg, loc, rest[1:], *dataRootFlag == "")
	case "installer":
		return loc, cmdInstaller(cfg, loc, rest[1:])
	case "plugin":
		return loc, cmdPlugin(cfg, loc, rest[1:])
	case "version", "-v", "--version":
		fmt.Printf("reims-go %s\n", version.Version)
		return loc, nil
	case "help", "-h", "--help":
		printUsage(loc)
		return loc, nil
	default:
		return loc, fmt.Errorf("unknown command %q", rest[0])
	}
}

func printUsage(loc i18n.Locale) {
	fmt.Println(i18n.T(loc, "cli.usage.header"))
	fmt.Println("\n" + i18n.T(loc, "cli.usage.section_usage"))
	fmt.Println(i18n.T(loc, "cli.usage.line_gui"))
	fmt.Println(i18n.T(loc, "cli.usage.line_cmd"))
	fmt.Println("\n" + i18n.T(loc, "cli.usage.ps_hint"))
	fmt.Println("\n" + i18n.T(loc, "cli.usage.section_commands"))
	for _, k := range []string{
		"cli.usage.cmd_doctor",
		"cli.usage.cmd_rt_avail",
		"cli.usage.cmd_rt_fetch",
		"cli.usage.cmd_rt_install",
		"cli.usage.cmd_rt_list",
		"cli.usage.cmd_rt_use",
		"cli.usage.cmd_rt_remove",
		"cli.usage.cmd_vm_list",
		"cli.usage.cmd_vm_create",
		"cli.usage.cmd_vm_set",
		"cli.usage.cmd_vm_resize",
		"cli.usage.cmd_vm_compact",
		"cli.usage.cmd_vm_start",
		"cli.usage.cmd_vm_stop",
		"cli.usage.cmd_vm_suspend",
		"cli.usage.cmd_vm_resume",
		"cli.usage.cmd_vm_discard_suspend",
		"cli.usage.cmd_vm_type",
		"cli.usage.cmd_inst_list",
		"cli.usage.cmd_inst_dl",
		"cli.usage.cmd_inst_cached",
		"cli.usage.cmd_inst_del",
		"cli.usage.cmd_plugin",
		"cli.usage.cmd_version",
	} {
		fmt.Println(i18n.T(loc, k))
	}
}

func cmdDoctor(cfg *config.Config, loc i18n.Locale, args []string) error {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "Output JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	rep := host.Inspect(cfg.DataRoot)
	active, _ := rt.ResolveActive(cfg)

	if *asJSON {
		payload := map[string]any{
			"host":    rep,
			"config":  cfg,
			"runtime": active,
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(payload)
	}

	fmt.Printf("=== %s ===\n", i18n.T(loc, "doctor.title"))
	fmt.Printf("%-36s: %s/%s\n", i18n.T(loc, "doctor.os"), rep.OS, rep.Arch)
	fmt.Printf("%-36s: %dC / %dT\n", i18n.T(loc, "doctor.cpu"), rep.PhysicalCores, rep.LogicalCPUs)
	if rep.HasHybridCores {
		fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.pcores"), i18n.T(loc, "doctor.pcores.detail", rep.PCoreCount, rep.PCoreMaskHex, rep.PCoreLogicalCPUs))
		fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.ecores"), i18n.T(loc, "doctor.ecores.detail", rep.ECoreCount, rep.ECoreLogicalCPUs))
	}
	if rep.TotalRAMGB > 0 {
		fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.ram"), i18n.T(loc, "doctor.ram.detail", rep.TotalRAMGB, rep.AvailRAMGB))
	}
	if rep.FreeDiskGB > 0 {
		fmt.Printf("%-36s: %.1f GB (%s)\n", i18n.T(loc, "doctor.disk"), rep.FreeDiskGB, rep.DataRoot)
	}

	whpxKey := "doctor.whpx.unsupported"
	switch rep.WHPX {
	case host.WHPXReady:
		whpxKey = "doctor.whpx.ok"
	case host.WHPXNoHypervisor:
		whpxKey = "doctor.whpx.no_hv"
	case host.WHPXMissing:
		whpxKey = "doctor.whpx.missing"
	}
	fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.whpx"), i18n.T(loc, whpxKey))

	if rep.VulkanProbeError != "" {
		fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.gpu"), i18n.M(loc, "doctor.gpu.probe_failed", i18n.Vars{"detail": rep.VulkanProbeError}))
	}
	if len(rep.GPUs) == 0 && rep.VulkanProbeError == "" {
		fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.gpu"), i18n.T(loc, "doctor.gpu.none"))
	} else if len(rep.GPUs) > 0 {
		fmt.Printf("%s:\n", i18n.T(loc, "doctor.gpu"))
		for _, g := range rep.GPUs {
			tags := []string{}
			if rep.RecommendedGPU != nil && sameGPU(rep.RecommendedGPU, &g) {
				tags = append(tags, i18n.T(loc, "doctor.gpu.recommended"))
			}
			if g.Compat != "" {
				tags = append(tags, i18n.T(loc, "doctor.gpu.compat."+string(g.Compat)))
			}
			tagStr := ""
			if len(tags) > 0 {
				tagStr = " [" + strings.Join(tags, " | ") + "]"
			}
			meta := []string{}
			if g.VendorID != "" && g.DeviceID != "" {
				meta = append(meta, g.VendorID+":"+g.DeviceID)
			}
			if g.VulkanVersion != "" {
				meta = append(meta, "Vulkan "+g.VulkanVersion)
			}
			if g.DriverVersion != "" {
				meta = append(meta, "drv "+g.DriverVersion)
			}
			metaStr := ""
			if len(meta) > 0 {
				metaStr = " (" + strings.Join(meta, ", ") + ")"
			}
			fmt.Printf("  - [%s] %s%s%s\n", g.Kind, g.Name, metaStr, tagStr)
			if g.VulkanICD != "" {
				fmt.Printf("      ICD: %s\n", g.VulkanICD)
			}
			if note := formatGPUCompatNote(loc, g); note != "" {
				fmt.Printf("      ! %s\n", note)
			}
		}
	}

	if active == nil {
		fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.runtime"), i18n.T(loc, "doctor.runtime.none"))
	} else {
		fmt.Printf("%-36s: %s\n", i18n.T(loc, "doctor.runtime"), i18n.T(loc, "doctor.runtime.active", active.Commit, active.Dir))
	}
	if len(rep.DeepBackingChains) > 0 {
		fmt.Printf("%s:\n", i18n.T(loc, "doctor.cow_chain"))
		for _, c := range rep.DeepBackingChains {
			if c.Broken {
				fmt.Printf("  ! %s\n", i18n.T(loc, "doctor.cow_chain.broken", c.VMName, c.Depth, c.Path))
			} else {
				fmt.Printf("  ! %s\n", i18n.T(loc, "doctor.cow_chain.item", c.VMName, c.Depth, host.BackingChainWarnDepth))
			}
		}
	}
	return nil
}

func sameGPU(a, b *host.GPUInfo) bool {
	if a == nil || b == nil {
		return false
	}
	if a.VendorID != "" && a.DeviceID != "" && b.VendorID != "" && b.DeviceID != "" {
		return a.VendorID == b.VendorID && a.DeviceID == b.DeviceID
	}
	return a.VulkanICD != "" && a.VulkanICD == b.VulkanICD && a.Name == b.Name
}

func formatGPUCompatNote(loc i18n.Locale, g host.GPUInfo) string {
	switch g.CompatCode {
	case "amd_legacy_win_driver":
		return i18n.T(loc, "doctor.gpu.warn.amd_legacy", g.CompatDetail)
	case "amd_rdna2_device_lost":
		return i18n.T(loc, "doctor.gpu.warn.amd_rdna2", g.CompatDetail)
	case "vulkan_too_old":
		return i18n.T(loc, "doctor.gpu.err.vulkan_too_old", g.CompatDetail)
	case "vulkan_missing_extensions":
		return i18n.T(loc, "doctor.gpu.err.missing_ext", g.CompatDetail)
	case "vulkan_cpu":
		return i18n.T(loc, "doctor.gpu.err.vulkan_cpu")
	default:
		return ""
	}
}

func cmdRuntime(cfg *config.Config, loc i18n.Locale, args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: reims-go runtime <available|fetch|install|list|use|remove>")
	}
	switch args[0] {
	case "install":
		if len(args) < 2 {
			return fmt.Errorf("usage: reims-go runtime install <archive.tar.zst|zip>")
		}
		inst, err := rt.InstallFromArchive(cfg, args[1])
		if err != nil {
			if errors.Is(err, rt.ErrRuntimeInUse) {
				return i18n.NewCodedError(loc, "E_RUNTIME_IN_USE", "runtime.install_in_use", nil, err)
			}
			return err
		}
		cfg.ActiveRuntime = inst.Commit
		if err := config.Save("", cfg); err != nil {
			return err
		}
		fmt.Println(i18n.T(loc, "runtime.installed", inst.Commit, inst.Dir))
		return nil
	case "list":
		list, err := rt.List(cfg)
		if err != nil {
			return err
		}
		if len(list) == 0 {
			fmt.Println(i18n.T(loc, "runtime.empty"))
			return nil
		}
		for _, item := range list {
			mark := " "
			if item.Active {
				mark = "*"
			}
			kind := item.Kind
			if kind == "" {
				kind = item.Manifest.EffectiveKind()
			}
			apiVer := item.Manifest.EffectiveRuntimeAPI()
			caps := strings.Join(item.Manifest.EffectiveCapabilities(), ",")
			if caps != "" {
				caps = " [" + caps + "]"
			}
			fmt.Printf("%s %-11s %-12s api=%-6s %s%s (%s)\n", mark, kind, item.Commit, apiVer, item.Manifest.QemuVersion, caps, item.Dir)
		}
		return nil
	case "use":
		if len(args) < 2 {
			return fmt.Errorf("usage: reims-go runtime use <commit>")
		}
		list, err := rt.List(cfg)
		if err != nil {
			return err
		}
		for _, item := range list {
			if item.Commit == args[1] {
				cfg.ActiveRuntime = item.Commit
				if err := config.Save("", cfg); err != nil {
					return err
				}
				fmt.Println(i18n.T(loc, "runtime.activated", item.Commit))
				return nil
			}
		}
		return fmt.Errorf("%s", i18n.T(loc, "runtime.not_found", args[1]))
	case "remove", "rm", "delete":
		if len(args) < 2 {
			return fmt.Errorf("usage: reims-go runtime remove <commit>")
		}
		inst, err := rt.Remove(cfg, args[1])
		if err != nil {
			switch {
			case errors.Is(err, rt.ErrNotFound):
				return fmt.Errorf("%s", i18n.T(loc, "runtime.not_found", args[1]))
			case errors.Is(err, rt.ErrRemoveActive):
				return fmt.Errorf("%s", i18n.T(loc, "runtime.remove_active", args[1]))
			case errors.Is(err, rt.ErrRuntimeInUse):
				return fmt.Errorf("%s", i18n.T(loc, "runtime.remove_in_use", args[1]))
			default:
				return err
			}
		}
		fmt.Println(i18n.T(loc, "runtime.removed", inst.Commit, inst.Dir))
		return nil
	case "available":
		return cmdRuntimeAvailable(cfg, loc, args[1:])
	case "fetch":
		return cmdRuntimeFetch(cfg, loc, args[1:])
	default:
		return fmt.Errorf("unknown runtime subcommand %q", args[0])
	}
}

func cmdVM(cfg *config.Config, loc i18n.Locale, args []string, viaWindow bool) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: reims-go vm <list|create|set|start|stop|suspend|resume|discard-suspend|eject|type>")
	}
	ctx := context.Background()

	switch args[0] {
	case "list":
		mgr, router, err := openCLIPluginManager(cfg, false)
		if err != nil {
			return err
		}
		defer mgr.Close()
		svc := lifecycle.New(mgr.Registry(), router, nil)
		vms, err := svc.List(ctx)
		if len(vms) == 0 {
			if err != nil {
				return err
			}
			fmt.Println(i18n.T(loc, "vm.empty"))
			return nil
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return errors.Join(enc.Encode(vms), err)
	case "create":
		fs := flag.NewFlagSet("vm create", flag.ContinueOnError)
		driverID := fs.String("driver", driver.BuiltinReimsMacOSDriverID, "Guest VM driver ID (default: builtin.driver.reims-macos)")
		dir := fs.String("dir", "", "Custom VM directory")
		macos := fs.String("macos", "tahoe", "macOS version (e.g. tahoe)")
		cpus := fs.Int("cpus", 8, "vCPU count")
		mem := fs.String("memory", "16G", "RAM size (e.g. 8G, 16G)")
		diskSize := fs.String("disk-size", "128G", "New disk size (e.g. 128G)")
		gpu := fs.String("gpu", "auto", "GPU selector or Vulkan ICD JSON path")
		capture := fs.Bool("capture", false, "Capture keyboard and mouse on window click")
		logs := fs.Bool("logs", true, "Keep graphics and serial logs")
		guestLang := fs.String("guest-lang", defaultMacOSGuestLang(loc), "macOS boot/recovery language prev-lang:kbd (e.g. zh-Hans:0, en-US:0)")
		start := fs.Bool("start", false, "Start VM immediately after creation")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm create [flags] <name>")
		}
		name := fs.Arg(0)
		// Route non-reims guest drivers through the plugin Driver Router (§5.3, §10).
		if strings.TrimSpace(*driverID) != "" && *driverID != driver.BuiltinReimsMacOSDriverID {
			mgr, router, err := openCLIPluginManager(cfg, false)
			if err != nil {
				return err
			}
			defer mgr.Close()
			drv, err := router.DriverByID(*driverID)
			if err != nil {
				return err
			}
			req := driver.CreateRequest{
				DriverID: drv.ID(),
				Name:     name,
				Dir:      *dir,
				Options: map[string]any{
					"cpus":      *cpus,
					"memory":    *mem,
					"disk_size": *diskSize,
				},
			}
			if issues := drv.ValidateCreate(ctx, req); len(issues) > 0 {
				return fmt.Errorf("%s", issues[0].Message)
			}
			if err := drv.Create(ctx, req, os.Stdout, os.Stderr); err != nil {
				return err
			}
			if *start {
				svc := lifecycle.New(mgr.Registry(), router, nil)
				_, err := svc.Start(ctx, driver.NewVMRef(drv.ID(), name), os.Stdout, os.Stderr)
				return err
			}
			return nil
		}
		return createMacOSVM(ctx, cfg, loc, macOSCreateOptions{Name: name, Dir: *dir, MacOS: *macos, CPUs: *cpus, Memory: *mem, DiskSize: *diskSize, GPU: *gpu, Capture: *capture, Logs: *logs, GuestLang: *guestLang}, *start, viaWindow)
	case "set":
		fs := flag.NewFlagSet("vm set", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		cpus := fs.Int("cpus", 0, "vCPU count")
		mem := fs.String("memory", "", "RAM size")
		gpu := fs.String("gpu", "", "GPU selector or Vulkan ICD JSON")
		res := fs.String("resolution", "", "Window resolution WIDTHxHEIGHT")
		audioBackend := fs.String("audio-backend", "", "Audio backend (auto, dsound, none, wav)")
		guestLang := fs.String("guest-lang", "", "macOS boot/recovery language prev-lang:kbd")
		nestedVirt := fs.Bool("nested-virt", false, "Enable nested virtualization on the next cold start (macOS only)")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm set [--driver <id>] [flags] <name>")
		}
		changes := map[string]any{}
		if *cpus != 0 {
			changes["cpus"] = *cpus
		}
		if *mem != "" {
			changes["memory"] = *mem
		}
		if *gpu != "" {
			changes["gpu"] = *gpu
		}
		if *res != "" {
			changes["resolution"] = *res
		}
		if *audioBackend != "" {
			changes["audio_backend"] = *audioBackend
		}
		if *guestLang != "" {
			changes["guest_lang"] = *guestLang
		}
		fs.Visit(func(f *flag.Flag) {
			if f.Name == "nested-virt" {
				changes["nested_virt"] = *nestedVirt
			}
		})
		return setVM(ctx, cfg, *driverID, fs.Arg(0), changes)
	case "start":
		fs := flag.NewFlagSet("vm start", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm start [--driver <id>] <name>")
		}
		return startVMWithDriver(ctx, cfg, *driverID, fs.Arg(0), viaWindow)
	case "stop":
		fs := flag.NewFlagSet("vm stop", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm stop [--driver <id>] <name>")
		}
		return stopVM(ctx, cfg, *driverID, fs.Arg(0), false)
	case "suspend":
		fs := flag.NewFlagSet("vm suspend", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm suspend [--driver <id>] <name>")
		}
		return suspendVM(ctx, cfg, *driverID, fs.Arg(0))
	case "resume":
		fs := flag.NewFlagSet("vm resume", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm resume [--driver <id>] <name>")
		}
		return resumeVM(ctx, cfg, *driverID, fs.Arg(0))
	case "discard-suspend":
		fs := flag.NewFlagSet("vm discard-suspend", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm discard-suspend [--driver <id>] <name>")
		}
		return discardSuspendVM(ctx, cfg, *driverID, fs.Arg(0))
	case "delete":
		fs := flag.NewFlagSet("vm delete", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		keepFiles := fs.Bool("keep-files", false, "Delete registration but keep VM files")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm delete [--driver <id>] [--keep-files] <name>")
		}
		return deleteVM(ctx, cfg, *driverID, fs.Arg(0), *keepFiles)
	case "eject":
		fs := flag.NewFlagSet("vm eject", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm eject [--driver <id>] <name>")
		}
		return actionVM(ctx, cfg, *driverID, fs.Arg(0), "eject", nil)
	case "type":
		return typeMacOSVM(ctx, cfg, loc, args)
	case "resize":
		fs := flag.NewFlagSet("vm resize", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 2 {
			return fmt.Errorf("usage: reims-go vm resize [--driver <id>] <name> <size>  (e.g. 256G or +64G)")
		}
		res, err := resizeVM(ctx, cfg, *driverID, fs.Arg(0), fs.Arg(1))
		if err != nil {
			return err
		}
		fmt.Println(i18n.T(loc, "vm.resize.done", fs.Arg(0), float64(res.OldVirtualBytes)/float64(1<<30), float64(res.NewVirtualBytes)/float64(1<<30), res.GuestExpandCmd))
		return nil
	case "compact":
		fs := flag.NewFlagSet("vm compact", flag.ContinueOnError)
		driverID := fs.String("driver", "", "Owning driver ID when VM names are ambiguous")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("usage: reims-go vm compact [--driver <id>] <name>")
		}
		res, err := compactVM(ctx, cfg, *driverID, fs.Arg(0))
		if err != nil {
			return err
		}
		fmt.Println(i18n.T(loc, "vm.compact.done", fs.Arg(0), float64(res.BeforeBytes)/float64(1<<30), float64(res.AfterBytes)/float64(1<<30), float64(res.ReclaimedBytes)/float64(1<<30)))
		return nil
	default:
		return fmt.Errorf("unknown vm subcommand %q", strings.Join(args, " "))
	}
}

// readOnlySafeCommand reports whether cmd runs without writing to the data
// folder, so it may run while the folder is open read-only.
func readOnlySafeCommand(cmd string) bool {
	switch cmd {
	case "version", "-v", "--version", "help", "-h", "--help", "doctor":
		return true
	}
	return false
}
