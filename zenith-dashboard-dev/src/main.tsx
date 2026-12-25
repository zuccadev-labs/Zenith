import "@zuccadev-labs/zuix/styles.css";
import "@zuccadev-labs/zuix/tokens/zenith.css";
import "@zuccadev-labs/zuix/tokens/fonts/zenith.css";
import "@core/styles.css";
import "./styles.css";
import "@core/ui/icons";
import { Provider } from "jotai";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { DashboardRoot } from "@core/ui/DashboardRoot";
import { App } from "./App";
import { store } from "./state";

const basename = new URL(document.baseURI).pathname.replace(/\/$/, "");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Provider store={store}>
      <BrowserRouter basename={basename || "/"}>
        <DashboardRoot name="Zenith Dashboard">
          <App />
        </DashboardRoot>
      </BrowserRouter>
    </Provider>
  </StrictMode>,
);
