/**
 * Our thin layer over glisse (Liquid Glass): the app imports controls from here, never from glisse, so defaults and
 * fixes live in one place. Glass is for what you touch; content sits on the `surface` utility (styles/app.css).
 */
import {
  Button as GlisseButton,
  type ButtonProps as GlisseButtonProps,
  Progress as GlisseProgress,
  SegmentedControl as GlisseSegmentedControl,
  TabBar as GlisseTabBar,
} from "glisse";
import type { ComponentProps } from "react";

export interface ButtonProps extends Omit<GlisseButtonProps, "variant" | "size"> {
  /** `filled` is the one main action of a view; `glass` everything else. */
  variant?: "filled" | "glass";
}

/** Always 40 px high (glisse's `lg`), padded to the 44 px touch target by its surroundings. */
export function Button({ variant = "glass", type = "button", ...props }: ButtonProps) {
  return <GlisseButton {...props} type={type} variant={variant} size="lg" />;
}

export function SegmentedControl(props: ComponentProps<typeof GlisseSegmentedControl>) {
  return <GlisseSegmentedControl size="lg" {...props} />;
}

export function TabBar({ className, ...props }: ComponentProps<typeof GlisseTabBar>) {
  return <GlisseTabBar {...props} className={["tab-bar", className].filter(Boolean).join(" ")} />;
}

export function Progress(props: ComponentProps<typeof GlisseProgress>) {
  return <GlisseProgress {...props} />;
}
