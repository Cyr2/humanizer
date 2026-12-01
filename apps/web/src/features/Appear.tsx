import { motion } from "motion/react";
import type { ReactNode } from "react";

/** A card arriving: rises in on a spring, each a beat after the one before it. Leaves by shrinking away. */
export function Appear({ index, children }: { index: number; children: ReactNode }) {
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 24, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.18 } }}
      transition={{ type: "spring", bounce: 0.3, duration: 0.6, delay: Math.min(index, 6) * 0.06 }}
    >
      {children}
    </motion.div>
  );
}
