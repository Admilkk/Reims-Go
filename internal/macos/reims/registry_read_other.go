//go:build !windows

package reims

import "os"

func readVMMetadata(path string) ([]byte, error) {
	return os.ReadFile(path)
}
