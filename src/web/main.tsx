import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./errorBoundary";
import { trackHistory } from "./history";
import "./styles.css";

trackHistory();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary className="x-login">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
