import "@fontsource-variable/outfit";
import "./styles/app.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

// One look, the mockup's: glisse follows the system's dark mode unless told otherwise.
document.documentElement.dataset.theme = "light";

const root = document.getElementById("root");
if (!root) throw new Error("#root manque dans index.html");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
