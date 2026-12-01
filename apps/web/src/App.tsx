import { History, Upload } from "lucide-react";
import { MotionConfig } from "motion/react";
import { useState } from "react";
import { DropScreen } from "./features/DropScreen.tsx";
import { HistoryScreen } from "./features/HistoryScreen.tsx";
import { TabBar } from "./ui/controls.tsx";

const TABS = [
  { value: "deposer", label: "Déposer", icon: <Upload size={22} /> },
  { value: "historique", label: "Historique", icon: <History size={22} /> },
];

export function App() {
  const [tab, setTab] = useState("deposer");
  return (
    // Reduced motion: no slides, springs or scale, while fades and the progress figures stay.
    <MotionConfig reducedMotion="user">
      {/* Both stay mounted: a document running on Déposer keeps its card while the history is open. */}
      <div hidden={tab !== "deposer"}>
        <DropScreen />
      </div>
      {tab === "historique" && <HistoryScreen />}
      <TabBar aria-label="Navigation" items={TABS} value={tab} onValueChange={setTab} />
    </MotionConfig>
  );
}
