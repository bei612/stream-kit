package main

import (
	"context"
	"flag"
	"fmt"

	"github.com/stream-kit/orchestrator/internal/display"
	"github.com/stream-kit/orchestrator/internal/model"
)

func checkDisplay(args []string) error {
	flags := flag.NewFlagSet("check-display", flag.ContinueOnError)
	var requirement model.DisplayRequirement
	flags.StringVar(&requirement.Output, "output", "", "required X11 output")
	flags.StringVar(&requirement.Resolution, "resolution", "", "optional required widthxheight")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if !requirement.Enabled() || flags.NArg() != 0 {
		return fmt.Errorf("usage: orchestrator check-display --output NAME [--resolution WIDTHxHEIGHT]")
	}
	return display.Check(context.Background(), requirement, nil)
}
