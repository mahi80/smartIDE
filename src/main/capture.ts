import { desktopCapturer, screen, systemPreferences } from 'electron'

const MAX_EDGE = 1920
const JPEG_QUALITY = 82

function permissionHint(): string {
  if (process.platform === 'darwin') {
    if (systemPreferences.getMediaAccessStatus('screen') === 'granted') return ''
    return ' Allow SmartIDE under System Settings → Privacy & Security → Screen & System Audio Recording, then relaunch.'
  }
  if (process.platform === 'linux') {
    const wayland =
      Boolean(process.env.WAYLAND_DISPLAY) || process.env.XDG_SESSION_TYPE?.toLowerCase() === 'wayland'
    if (wayland) {
      return ' On Wayland, screen capture uses the xdg-desktop-portal (PipeWire) picker; install xdg-desktop-portal plus a backend (xdg-desktop-portal-gnome/kde/wlr), or log in with an X11/XWayland session.'
    }
    return ' On Linux, screen capture needs a working X11 display or xdg-desktop-portal (PipeWire); start the desktop session with DISPLAY set and try again.'
  }
  return ''
}

export interface Screenshot {
  data: string
  width: number
  height: number
  displayId: string
}

export async function captureActiveDisplay(): Promise<Screenshot> {
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const scale = display.scaleFactor || 1
  const nativeWidth = display.size.width * scale
  const nativeHeight = display.size.height * scale
  const downscale = Math.min(1, MAX_EDGE / Math.max(nativeWidth, nativeHeight))
  const width = Math.max(1, Math.round(nativeWidth * downscale))
  const height = Math.max(1, Math.round(nativeHeight * downscale))

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height },
    fetchWindowIcons: false
  })

  if (!sources.length) {
    throw new Error(`No screen capture sources are available.${permissionHint()}`)
  }

  const displays = screen.getAllDisplays()
  const displayIndex = displays.findIndex((item) => item.id === display.id)
  const source =
    sources.find((item) => item.display_id && item.display_id === String(display.id)) ??
    (displayIndex >= 0 ? sources[displayIndex] : undefined) ??
    sources[0]

  const image = source.thumbnail
  const size = image.getSize()
  if (!size.width || !size.height) {
    throw new Error(`Screen capture returned an empty image.${permissionHint()}`)
  }

  return {
    data: image.toJPEG(JPEG_QUALITY).toString('base64'),
    width: size.width,
    height: size.height,
    displayId: String(display.id)
  }
}
