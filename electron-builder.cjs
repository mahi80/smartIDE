const env = process.env
const envText = (name) => (typeof env[name] === 'string' ? env[name].trim() : '')

// Signing/notarization activate only when CI secrets are present; otherwise
// keep the existing unsigned Windows and ad-hoc macOS builds.
const windowsCert = Boolean(envText('WIN_CSC_LINK') || envText('CSC_LINK'))
const windowsPublisher = envText('WIN_CSC_PUBLISHER_NAME')
const macCert = Boolean(envText('CSC_LINK') || envText('CSC_NAME'))
const macNotarize = Boolean(
  (envText('APPLE_API_KEY') && envText('APPLE_API_KEY_ID') && envText('APPLE_API_ISSUER')) ||
    (envText('APPLE_ID') && envText('APPLE_APP_SPECIFIC_PASSWORD') && envText('APPLE_TEAM_ID')) ||
    (envText('APPLE_KEYCHAIN') && envText('APPLE_KEYCHAIN_PROFILE'))
)

if (macCert && !macNotarize) {
  console.warn(
    'SmartIDE macOS build will be signed but not notarized: set APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID or APPLE_API_KEY/APPLE_API_KEY_ID/APPLE_API_ISSUER.'
  )
}
if (!windowsCert) {
  console.log('SmartIDE Windows build is unsigned: set WIN_CSC_LINK (and CSC_KEY_PASSWORD) to sign.')
}
if (!macCert) {
  console.log('SmartIDE macOS build is ad-hoc signed: set CSC_LINK (and CSC_KEY_PASSWORD) plus notarization secrets to sign and notarize.')
}

module.exports = {
  appId: 'com.smartide.app',
  productName: 'SmartIDE',
  artifactName: 'SmartIDE-Setup.${ext}',
  directories: {
    output: 'release'
  },
  files: [
    'out/**/*',
    'package.json',
    '!node_modules/@napi-rs/canvas/**',
    '!node_modules/@napi-rs/canvas-*/**'
  ],
  extraResources: [
    {
      from: 'resources/prep.md',
      to: 'prep.md'
    },
    {
      from: 'resources/design.md',
      to: 'design.md'
    },
    {
      from: 'resources/design-template.md',
      to: 'design-template.md'
    },
    {
      from: 'resources/design-template-hld.md',
      to: 'design-template-hld.md'
    },
    {
      from: 'resources/cra',
      to: 'cra'
    },
    'python/**'
  ],
  asarUnpack: [
    'node_modules/onnxruntime-node/**',
    'node_modules/node-pty/**',
    'node_modules/@llamaindex/**',
    'node_modules/@img/**',
    'node_modules/@duckdb/**'
  ],
  win: windowsCert
    ? {
        target: 'nsis',
        signAndEditExecutable: true,
        verifyUpdateCodeSignature: true,
        signtoolOptions: {
          signingHashAlgorithms: ['sha256'],
          rfc3161TimeStampServer: 'http://timestamp.digicert.com',
          ...(windowsPublisher ? { publisherName: windowsPublisher } : {})
        }
      }
    : {
        target: 'nsis',
        signAndEditExecutable: false,
        verifyUpdateCodeSignature: false
      },
  publish: [
    {
      provider: 'github',
      owner: 'mahi80',
      repo: 'smartide-downloads'
    }
  ],
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: true,
    include: 'build/installer.nsh',
    deleteAppDataOnUninstall: false
  },
  mac: {
    target: [
      {
        target: 'dmg',
        arch: ['arm64', 'x64']
      }
    ],
    category: 'public.app-category.developer-tools',
    artifactName: 'SmartIDE-${version}-${arch}.${ext}',
    extendInfo: {
      NSMicrophoneUsageDescription:
        'SmartIDE uses the microphone so you can talk in live session meetings.'
    },
    ...(macCert
      ? {
          hardenedRuntime: true,
          entitlements: 'build/entitlements.mac.plist',
          entitlementsInherit: 'build/entitlements.mac.inherit.plist',
          notarize: macNotarize
        }
      : {
          identity: '-',
          hardenedRuntime: false,
          notarize: false
        })
  },
  dmg: {
    title: 'SmartIDE ${version}'
  },
  linux: {
    target: [
      {
        target: 'AppImage',
        arch: ['x64']
      },
      {
        target: 'deb',
        arch: ['x64']
      }
    ],
    category: 'Development',
    maintainer: 'mahi80 <mahi80@users.noreply.github.com>',
    artifactName: 'SmartIDE-${version}-${arch}.${ext}'
  }
}
