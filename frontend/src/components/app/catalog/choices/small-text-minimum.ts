import { CHOICE_SETTINGS } from "../choice-settings";

const tailwindSizes = {
  xs: "0.75rem",
  sm: "0.875rem",
  base: "1rem",
  lg: "1.125rem",
  xl: "1.25rem",
  "2xl": "1.5rem",
  "3xl": "1.875rem",
  "4xl": "2.25rem",
  "5xl": "3rem",
  "6xl": "3.75rem",
  "7xl": "4.5rem",
  "8xl": "6rem",
  "9xl": "8rem",
};

const roleSizes = {
  badge: [10, 12],
  caption: [11, 16],
  label: [12, 16],
  "body-sm": [13, 20],
  body: [14, 20],
  "title-panel": [18, 26],
  "title-detail": [20, 28],
  stat: [24, 32],
  "title-page": [28, 36],
} as const;

const scale = "var(--glint-ui-text-scale, 1)";
const pixelLength = /^\d+(?:\.\d+)?px$/;
const scaledLineHeight = /^calc\((\d+(?:\.\d+)?px) \* (.+)\)$/;

export function lineHeightFloorPx(lineHeight: number, sizePx: number, minimum: number): number {
  return lineHeight * Math.min(1, minimum / sizePx);
}

export function smallTextMinimumValues(
  minPx: 11 | 12,
  base?: Readonly<Record<string, string>>,
): Record<string, string> {
  const values: Record<string, string> = {};
  const sizeFloor = (size: string) => `max(calc(${size} * ${scale}), min(${size}, ${minPx}px))`;

  for (const [token, size] of Object.entries(tailwindSizes)) {
    values[`--text-${token}`] = sizeFloor(size);
  }
  for (const [token, [size, lineHeight]] of Object.entries(roleSizes)) {
    values[`--text-${token}`] = sizeFloor(`${size}px`);
    const floor = Math.min(lineHeight, lineHeight * minPx / size);
    values[`--text-${token}--line-height`] = `max(calc(${lineHeight}px * ${scale}), ${floor}px)`;
  }

  for (const { name, today } of CHOICE_SETTINGS) {
    const original = base?.[name] ?? today;
    if (name.endsWith("-text-size")) {
      // The consuming utility still multiplies by the text scale.
      values[name] = `max(${original}, calc(min(${original}, ${minPx}px) / ${scale}))`;
    } else if (name.endsWith("-line-height")) {
      const match = base?.[name]?.match(scaledLineHeight);
      const scaledLength = match?.[2] === scale ? match[1] : undefined;
      const length = scaledLength ?? original;
      if (!pixelLength.test(length)) continue;

      // Registry line-height settings are consumed directly.
      const sizeName = name.replace(/-line-height$/, "-text-size");
      const size = base?.[sizeName] ?? CHOICE_SETTINGS.find((setting) => setting.name === sizeName)?.today;
      if (!size) continue;
      const sizePx = parseFloat(size) * (size.endsWith("rem") ? 16 : 1);
      const floor = lineHeightFloorPx(parseFloat(length), sizePx, minPx);
      const scaled = scaledLength ? original : `calc(${original} * ${scale})`;
      values[name] = `max(${scaled}, ${floor}px)`;
    }
  }
  return values;
}
