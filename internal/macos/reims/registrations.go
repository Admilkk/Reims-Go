package reims

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/Nwflower/reims-go/internal/config"
	"github.com/Nwflower/reims-go/internal/driver"
	"github.com/pelletier/go-toml/v2"
)

// ListRegisteredVMs reads the existing reims-ctl registry, including custom
// directories, without loading a runtime or changing the registry.
// Format: reims-vgpu 3731afd, crates/reims-ctl/src/vm.rs:974-1002.
func ListRegisteredVMs(dataRoot string) ([]driver.VMInfo, error) {
	dir, overridden := os.LookupEnv("REIMS_CTL_CONFIG_DIR")
	if !overridden {
		dir = filepath.Join((&config.Config{DataRoot: dataRoot}).XDGConfigDir(), "reims-ctl")
	}
	return readRegisteredVMs(dir)
}

func readRegisteredVMs(dir string) ([]driver.VMInfo, error) {
	path := filepath.Join(dir, "vms.toml")
	raw, err := readVMMetadata(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var registry struct {
		VMs []struct {
			Name string `toml:"name"`
			Dir  string `toml:"dir"`
		} `toml:"vm"`
	}
	if err := toml.Unmarshal(raw, &registry); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	vms := make([]driver.VMInfo, 0, len(registry.VMs))
	for _, entry := range registry.VMs {
		if entry.Name == "" || entry.Dir == "" {
			return nil, fmt.Errorf("incomplete VM registration in %s", path)
		}
		vms = append(vms, driver.VMInfo{
			Name:      entry.Name,
			Directory: filepath.Clean(entry.Dir),
		})
	}
	return vms, nil
}

// vmSystemDisk mirrors reims-ctl's Vm::disk, which resolves relative paths
// against the registered VM directory.
func vmSystemDisk(dir string) (string, error) {
	raw, err := readVMMetadata(filepath.Join(dir, "vm.toml"))
	if err != nil {
		return "", err
	}
	var vm struct {
		Disk string `toml:"disk"`
	}
	if err := toml.Unmarshal(raw, &vm); err != nil {
		return "", err
	}
	if strings.TrimSpace(vm.Disk) == "" {
		return "", fmt.Errorf("VM config in %s has no system disk", dir)
	}
	if filepath.IsAbs(vm.Disk) {
		return filepath.Clean(vm.Disk), nil
	}
	return filepath.Join(dir, vm.Disk), nil
}
