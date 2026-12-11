import product from '../../../release/product.json' with { type: 'json' };

export const productVersionLabel = `${product.name} ${product.version ?? 'Beta'}`;
