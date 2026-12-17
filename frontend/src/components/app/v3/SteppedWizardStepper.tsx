"use client";

import React from "react";
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

export interface SteppedWizardStepperStep {
  label: React.ReactNode;
}

export interface SteppedWizardStepperProps {
  steps: readonly SteppedWizardStepperStep[];
  currentStep: number;
  showLabels?: boolean;
  className?: string;
}

export function SteppedWizardStepper({
  steps,
  currentStep,
  showLabels = true,
  className,
}: SteppedWizardStepperProps) {
  return (
    <div
      data-component="desktop_v3_stepped-wizard_stepper-desktop"
      className={cn(
        "shrink-0 flex w-full items-start justify-center gap-0 overflow-visible py-[calc(0.225rem*var(--glint-ui-scale,1))] md:w-auto",
        showLabels ? "min-h-[calc(2.6rem*var(--glint-ui-scale,1))]" : "min-h-[calc(2.16rem*var(--glint-ui-scale,1))]",
        className,
      )}
    >
      {steps.map((step, idx) => {
        const isCompleted = idx < currentStep;
        const isCurrent = idx === currentStep;

        return (
          <React.Fragment key={idx}>
            <div
              data-component="desktop_v3_stepped-wizard_stepper-desktop_item"
              className={cn(
                "flex flex-col items-center overflow-visible text-center",
                showLabels ? "min-w-0 flex-1 gap-2 md:w-[calc(3.65rem*var(--glint-ui-scale,1))] md:flex-none md:shrink-0" : "w-[calc(1.575rem*var(--glint-ui-scale,1))] shrink-0",
              )}
            >
              <div data-component="desktop_v3_stepped-wizard_stepper-desktop_item_step" className="flex h-[calc(1.575rem*var(--glint-ui-scale,1))] items-center justify-center overflow-visible">
                <div
                  data-component="desktop_v3_stepped-wizard_stepper-desktop_item_step_circle"
                  className={cn(
                    "flex h-[calc(1.575rem*var(--glint-ui-scale,1))] w-[calc(1.575rem*var(--glint-ui-scale,1))] items-center justify-center rounded-full text-[calc(0.612rem*var(--glint-ui-text-scale,1))] font-bold transition-all duration-300 will-change-transform",
                    isCompleted && "bg-v3-primary text-white shadow-[0_2px_8px_hsla(214,100%,34%,0.2)]",
                    isCurrent && "scale-110 bg-v3-primary text-white shadow-[0_2px_12px_hsla(214,100%,34%,0.3)]",
                    !isCompleted && !isCurrent && "border-2 border-v3-border bg-v3-dim-white text-v3-text-muted",
                  )}
                >
                  {isCompleted ? <Check className="h-[calc(0.7875rem*var(--glint-ui-scale,1))] w-[calc(0.7875rem*var(--glint-ui-scale,1))]" strokeWidth={3} /> : idx + 1}
                </div>
              </div>
              {showLabels && (
                <span
                  data-component="desktop_v3_stepped-wizard_stepper-desktop_item_label"
                  className={cn(
                    "block w-full text-center text-[calc(0.535rem*var(--glint-ui-text-scale,1))] font-semibold leading-none whitespace-normal transition-colors md:whitespace-nowrap",
                    (isCompleted || isCurrent) ? "text-v3-primary" : "text-v3-text-muted",
                  )}
                >
                  {step.label}
                </span>
              )}
            </div>
            {idx < steps.length - 1 && (
              <div
                data-component="desktop_v3_stepped-wizard_stepper-desktop_connector"
                className={cn(
                  "mt-[calc(0.73125rem*var(--glint-ui-scale,1))] h-[0.1125rem] w-[calc(0.75rem*var(--glint-ui-scale,1))] shrink-0 rounded-full md:w-[calc(1.45rem*var(--glint-ui-scale,1))]",
                  idx < currentStep ? "bg-v3-primary" : "bg-v3-border",
                )}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
