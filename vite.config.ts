import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig(({mode})=>({plugins:[react()],// "phone" mode listens on the Wi-Fi/LAN so a phone can open the live dev server (the API stays private on 127.0.0.1:4000 behind the proxy).
server:{host:mode==='phone'?'0.0.0.0':'127.0.0.1',port:({complainant:5173,hod:5174,maintenance:5175,maintenance2:5176,phone:5180} as Record<string,number>)[mode]||5173,strictPort:true,proxy:{'/api':{target:'http://127.0.0.1:4000',changeOrigin:false}}},build:{outDir:'dist'}}));
