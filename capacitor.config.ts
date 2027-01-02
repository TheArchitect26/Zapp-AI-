import type { CapacitorConfig } from '@capacitor/cli';

const rawServerUrl = process.env.CAPACITOR_SERVER_URL?.trim();
const serverUrl = rawServerUrl && rawServerUrl.length > 0 ? rawServerUrl : 'https://zappops.co.za';

const config: CapacitorConfig = {
  appId: 'za.co.zappops.app',
  appName: 'Zapp AI',
  webDir: 'dist',
  backgroundColor: '#09090B',
  server: {
    url: serverUrl,
    cleartext: serverUrl.startsWith('http://'),
    androidScheme: 'https',
    allowNavigation: [
      'zappops.co.za',
      '*.zappops.co.za',
      'checkout.paystack.com',
      '*.paystack.com',
      'standard.paystack.co',
    ],
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#09090B',
    zoomEnabled: false,
    initialFocus: true,
  },
};

export default config;
