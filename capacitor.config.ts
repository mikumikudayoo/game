import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.entropy.game',
  appName: 'ENTROPY',
  webDir: 'packages/client/dist',
  backgroundColor: '#05070f',
  android: { backgroundColor: '#05070f' },
  server: { androidScheme: 'https' },
};

export default config;
