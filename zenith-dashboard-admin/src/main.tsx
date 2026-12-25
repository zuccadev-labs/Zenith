import "@zuccadev-labs/zuix/styles.css";
import "@zuccadev-labs/zuix/tokens/zenith.css";
import "@zuccadev-labs/zuix/tokens/fonts/zenith.css";
import "@core/styles.css";
import "./styles.css";
import "./icons";
import { Provider } from "jotai";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { DashboardFrame } from "@core/ui/DashboardRoot";
import { App } from "./App";

const basename = new URL(document.baseURI).pathname.replace(/\/$/, "");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Provider>
      <BrowserRouter basename={basename || "/"}>
        <DashboardFrame>
          <App />
        </DashboardFrame>
      </BrowserRouter>
    </Provider>
  </StrictMode>,
);
