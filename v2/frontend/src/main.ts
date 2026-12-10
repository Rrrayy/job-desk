import { createApp } from 'vue';
import App from './App.vue';
import { router } from './router';
import '../../web/styles.css';

const application = createApp(App);

application.use(router);
application.config.errorHandler = (error, _instance, context) => {
	console.error('求职工作台页面出错', context, error);
};
application.mount('#vue-app');

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
	void navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
		console.error('离线页面缓存未能启用', error);
	});
}
