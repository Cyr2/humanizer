import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect } from "react";

const DRAW = { duration: 0.5, ease: [0.32, 0.72, 0, 1] } as const;

/** A check mark in a disc; drawn stroke by stroke when the treatment just finished in front of you. */
export function CheckDraw({ celebrate }: { celebrate: boolean }) {
  return (
    <motion.svg
      aria-hidden
      viewBox="0 0 40 40"
      className="size-10 shrink-0 text-review"
      initial={celebrate ? { scale: 0.6, opacity: 0 } : false}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: "spring", bounce: 0.5, duration: 0.6 }}
    >
      <motion.circle
        cx="20"
        cy="20"
        r="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        initial={celebrate ? { pathLength: 0, opacity: 0 } : false}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={DRAW}
      />
      <motion.path
        d="M12.5 20.5l5 5 10-11"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={celebrate ? { pathLength: 0, opacity: 0 } : false}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ ...DRAW, delay: 0.35 }}
      />
    </motion.svg>
  );
}

/** A number that counts up from zero when `celebrate`, and is simply shown otherwise. */
export function CountUp({ value, celebrate }: { value: number; celebrate: boolean }) {
  const reduced = useReducedMotion();
  const shown = useMotionValue(celebrate && !reduced ? 0 : value);
  const rounded = useTransform(shown, (v) => Math.round(v));
  useEffect(() => {
    const controls = animate(shown, value, { duration: reduced ? 0 : 0.9, delay: 0.3, ease: [0.16, 1, 0.3, 1] });
    return () => controls.stop();
  }, [shown, value, reduced]);
  return <motion.span>{rounded}</motion.span>;
}
