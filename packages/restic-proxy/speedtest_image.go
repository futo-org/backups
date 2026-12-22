package main

import (
	"bufio"
	"encoding/json/v2"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"restic-proxy/internal/client"
	"restic-proxy/internal/speedimage"
)

func runSpeedTestImage(args []string, stdin io.Reader, stdout io.Writer) int {
	flags := flag.NewFlagSet("speed-test-image", flag.ContinueOnError)
	themeName := flags.String("theme", "dark", "colours to use: dark or light")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}

	theme, ok := speedimage.Themes[*themeName]
	if !ok {
		fmt.Fprintf(os.Stderr, "unknown theme %q: use dark or light\n", *themeName)
		return exitUsage
	}

	var result client.SpeedTestResult
	if err := json.UnmarshalRead(stdin, &result); err != nil {
		fmt.Fprintln(os.Stderr, "could not read the speed test result:", err)
		return exitFailed
	}

	output := bufio.NewWriter(stdout)
	if err := errors.Join(speedimage.Render(output, result, theme), output.Flush()); err != nil {
		fmt.Fprintln(os.Stderr, "could not draw the speed test image:", err)
		return exitFailed
	}

	return exitOk
}
