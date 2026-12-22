import React from "react";
import ReactDOM from "react-dom/client";
import { cargarIdioma } from "./idioma";
import { startTheme } from "./theme";

startTheme();

// App is imported afterwards: some of its texts are read once, when its modules load.
cargarIdioma()
  .then(() => import("./App"))
  .then(({ default: App }) => {
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  });
