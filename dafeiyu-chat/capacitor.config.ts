import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.dafeiyu.chat',
  appName: '鲸喜',
  webDir: 'dist',
  server: {
    androidScheme: 'http'
  }
};

export default config;