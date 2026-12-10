import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export function listFrontendAssets(directory) {
	const assets = [];
	const visit = (current) => {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const file = join(current, entry.name);
			if (entry.isDirectory()) visit(file);
			else if (entry.isFile()) assets.push(relative(directory, file).split(sep).join('/'));
		}
	};
	visit(directory);
	return assets.sort();
}
