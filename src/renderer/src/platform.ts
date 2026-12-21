export const IS_MAC = navigator.userAgent.includes('Mac')
export const IS_WIN = navigator.userAgent.includes('Windows')
export const IS_LINUX = !IS_MAC && !IS_WIN
export const MOD = IS_MAC ? '⌘' : 'Ctrl'
export const MOD_ALT = IS_MAC ? '⌘⌥' : 'Ctrl+Alt'
