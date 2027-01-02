export interface UpdateAdSlotConfig {
  /** 自定义 16:9 横幅图片地址；留空则显示简洁的「广告位招租」占位卡片 */
  imageUrl: string;
  /** 可选跳转链接（http:// 或 https://）；留空则不可点击 */
  linkUrl: string;
  /** 悬停提示与图片替代文本 */
  title?: string;
}

export const AD_CONTACT_WECHAT = 'ShibaPPT';

/**
 * 更新弹窗 16:9 广告位配置（默认留空展示招租占位卡片）。
 * 填写 `imageUrl` 与/或 `linkUrl` 即可在更新弹窗顶部展示可点击的 16:9 推广横幅。
 */
export const UPDATE_DIALOG_AD: UpdateAdSlotConfig = {
  imageUrl: '',
  linkUrl: '',
  title: '',
};
