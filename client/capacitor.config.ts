import type { CapacitorConfig } from '@capacitor/cli';

const debug = process.env.VIRTUE_CREW_ANDROID_DEBUG === '1';

export default {
  appId: 'com.virtuecrew.app',
  appName: 'Virtue Crew',
  webDir: debug ? 'dist-android-debug' : 'dist-android',
  server: {
    hostname: debug ? 'localhost' : 'android.virtue-crew.com',
    androidScheme: debug ? 'http' : 'https',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'native',
      initialViewportFitValueHint: 'contain',
    },
  },
} satisfies CapacitorConfig;
