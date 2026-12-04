import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { t } from "./i18n";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary scope={t.errors.scopeApp}>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
