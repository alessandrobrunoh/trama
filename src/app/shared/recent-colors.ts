import { Injectable, signal } from '@angular/core';

const STORAGE_KEY = 'trama.recent-colors.v1';
const COLOR = /^#[\da-f]{6}$/i;
const LIMIT = 8;

/** Shared, local-only palette for colors a person recently applied in Trama. */
@Injectable({ providedIn: 'root' })
export class RecentColors {
  readonly colors = signal<readonly string[]>(this.load());

  remember(value: string): void {
    const color = value.trim().toLowerCase();
    if (!COLOR.test(color)) return;
    const next = [color, ...this.colors().filter((item) => item !== color)].slice(0, LIMIT);
    this.colors.set(next);
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Private browsing or a locked-down browser can disable local storage.
    }
  }

  private load(): string[] {
    try {
      const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (!saved) return [];
      const parsed: unknown = JSON.parse(saved);
      return Array.isArray(parsed)
        ? parsed
            .filter((value): value is string => typeof value === 'string' && COLOR.test(value))
            .map((value) => value.toLowerCase())
            .filter((value, index, values) => values.indexOf(value) === index)
            .slice(0, LIMIT)
        : [];
    } catch {
      return [];
    }
  }
}
