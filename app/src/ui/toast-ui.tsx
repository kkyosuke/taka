"use client";

import "../../public/live/toast-ui.js";

export type ToastTone = "success" | "info" | "error";

export interface ToastAction {
  label: string;
  href?: string;
  onClick?: () => void;
}

export interface ToastOptions {
  tone?: ToastTone;
  duration?: number;
  dismissible?: boolean;
  source?: string;
  action?: ToastAction;
  onDismiss?: (reason: string) => void;
}

export interface ToastHandle {
  id: number;
  tone: ToastTone;
  message: string;
  hide: () => boolean;
  pause: () => boolean;
  resume: () => boolean;
}

interface TakaToastApi {
  show: (message: string, options?: ToastOptions) => ToastHandle | null;
  success: (message: string, options?: Omit<ToastOptions, "tone">) => ToastHandle | null;
  info: (message: string, options?: Omit<ToastOptions, "tone">) => ToastHandle | null;
  error: (message: string, options?: Omit<ToastOptions, "tone">) => ToastHandle | null;
  hide: (source?: string) => void;
}

function api(): TakaToastApi | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { takaToast?: TakaToastApi }).takaToast;
}

export function showToast(message: string, options?: ToastOptions): ToastHandle | null {
  return api()?.show(message, options) ?? null;
}

export function showSuccessToast(
  message: string,
  options?: Omit<ToastOptions, "tone">,
): ToastHandle | null {
  return api()?.success(message, options) ?? null;
}

export function showInfoToast(
  message: string,
  options?: Omit<ToastOptions, "tone">,
): ToastHandle | null {
  return api()?.info(message, options) ?? null;
}

export function showErrorToast(
  message: string,
  options?: Omit<ToastOptions, "tone">,
): ToastHandle | null {
  return api()?.error(message, options) ?? null;
}

export function hideToast(source?: string): void {
  api()?.hide(source);
}
