import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router";

import "./index.css";
import { limitConnections } from "./live/connectPolicy";
import MapViewerApp from "./mapviewer/MapViewerApp";

limitConnections();

window.wallpaperPropertyListener = {
    applyGeneralProperties: (properties: any) => {
        if (properties.fps) {
            window.wallpaperFpsLimit = properties.fps;
        }
    },
};

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
root.render(
    // <React.StrictMode>
    <BrowserRouter>
        <MapViewerApp />
    </BrowserRouter>,
    // </React.StrictMode>,
);
