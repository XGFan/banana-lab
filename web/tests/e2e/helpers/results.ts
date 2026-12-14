// 后端的 generate / reroll / nodes 响应总是带 results，页面只显示 results 对应的图
export const resultsFor = (images: Array<{ id: string; created_at: string }>) =>
  images.map((image) => ({
    id: `result-${image.id}`,
    asset_id: image.id,
    status: 'active',
    created_at: image.created_at,
    updated_at: image.created_at,
  }));
