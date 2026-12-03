import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles.css";
import "./theme.js";

import { createRoot } from "react-dom/client";

import { App } from "./App.js";

const root = document.querySelector("#root");

if (root === null) {
  throw new Error("Unable to find React root element.");
}

createRoot(root).render(<App />);
