export const checkIphone = () => {
    const u = navigator.userAgent;
    return !!u.match(/iPhone/i);
};
export const checkAndroid = () => {
    const u = navigator.userAgent;
    return !!u.match(/Android/i);
};
export const checkIpad = () => {
    const u = navigator.userAgent;
    return !!u.match(/iPad/i);
};
export const checkMobile = () => {
    const u = navigator.userAgent;
    return !!u.match(/Android/i) || !!u.match(/iPhone/i);
};

export function checkIos() {
    // iPad on iOS 13 detection
    const isIpad = navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints >= 1;
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || isIpad;
}

export const isIos = checkIos();
export const isMobileDevice = checkMobile() || isIos;

export const isSharedMemorySupported =
    typeof SharedArrayBuffer !== "undefined" && window.crossOriginIsolated === true;

export const isWallpaperEngine = !!window.wallpaperRegisterAudioListener;

export const isTouchDevice = !!(
    navigator.maxTouchPoints || "ontouchstart" in document.documentElement
);

function detectWebGL2Support(): boolean {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) {
        return false;
    }
    // Release the probe context immediately so we do not hold a WebGL context slot until GC.
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
}

export const isWebGL2Supported = detectWebGL2Support();

export const pixelRatio = window.devicePixelRatio || 1;
