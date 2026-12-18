"use client";

import { useSyncExternalStore } from "react";

export type ToasterLook = "card" | "bar";

export const DEFAULT_TOASTER_LOOK: ToasterLook = "card";

let currentLook: ToasterLook = DEFAULT_TOASTER_LOOK;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ToasterLook {
  return currentLook;
}

function getServerSnapshot(): ToasterLook {
  return DEFAULT_TOASTER_LOOK;
}

export function setToasterLook(look: ToasterLook | null): void {
  const nextLook = look ?? DEFAULT_TOASTER_LOOK;
  if (nextLook === currentLook) return;

  currentLook = nextLook;
  listeners.forEach((listener) => listener());
}

export function useToasterLook(): ToasterLook {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
