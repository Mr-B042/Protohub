import { Capacitor } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";
import { SplashScreen } from "@capacitor/splash-screen";

export const isNativeShell = Capacitor.isNativePlatform();
export const nativePlatform = Capacitor.getPlatform();

export async function bootstrapNativeShell(): Promise<void> {
  if (!isNativeShell) return;

  try {
    await StatusBar.setStyle({ style: Style.Dark });
  } catch {
    // Ignore platforms that don't expose this status bar API.
  }

  try {
    await StatusBar.setBackgroundColor({ color: "#0B1520" });
  } catch {
    // Ignore platforms that don't expose background color configuration.
  }

  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
  } catch {
    // Ignore platforms that don't support this behavior.
  }

  if (nativePlatform === "android") {
    void measureStatusBar();
    window.addEventListener("resize", () => { void measureStatusBar(); });
  }

  try {
    await SplashScreen.hide();
  } catch {
    // Ignore platforms where the splash screen is already hidden.
  }
}

/** The browser's own idea of the space under the status bar, in CSS px. */
function cssTopInset(): number {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;height:env(safe-area-inset-top,0px);visibility:hidden;pointer-events:none";
  document.body.appendChild(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height;
}

/**
 * Some phones (a Xiaomi on Android 14, 7 Dec 2026) draw the app underneath the
 * status bar and the page is told nothing, so the top bar and its Menu button
 * sat under the clock. When the browser reports no space but the page is as
 * tall as the whole screen, take the status bar's height from Android instead.
 * styles.css turns --sat-native into --sat, which moves the app down.
 */
async function measureStatusBar(): Promise<void> {
  try {
    if (cssTopInset() > 0) { document.documentElement.style.removeProperty("--sat-native"); return; }
    const info = await StatusBar.getInfo();
    const barHeight = Number(info.height) || 0;
    const underBar = barHeight > 0 && info.visible !== false && window.screen.height - window.innerHeight < barHeight - 2;
    if (underBar) document.documentElement.style.setProperty("--sat-native", `${barHeight}px`);
    else document.documentElement.style.removeProperty("--sat-native");
  } catch {
    // Older app without the status bar height: leave the layout as it is.
  }
}
