import React from "react";
import ReactDOM from "react-dom/client";
import { lazy, Suspense } from "react";
import App from "./App";

const Pizarra = lazy(() => import("./Pizarra"));
import { startTheme } from "./theme";

startTheme();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {location.hash === "#pizarra" ? (
      <Suspense fallback={null}>
        <Pizarra />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
