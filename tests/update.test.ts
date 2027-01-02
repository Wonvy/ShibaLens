import { describe, expect, it } from 'vitest';
import {
  clearSkippedUpdateVersion,
  closeUpdateDialog,
  compareSemver,
  openUpdateDialog,
  skipUpdateVersion,
} from '../apps/web/src/actions';
import { getState, setState } from '../apps/web/src/store';
import { AD_CONTACT_WECHAT, UPDATE_DIALOG_AD } from '../apps/web/src/updateAd';

describe('compareSemver', () => {
  it('compares standard semantic versions with or without v prefix', () => {
    expect(compareSemver('0.1.24', '0.1.23')).toBe(1);
    expect(compareSemver('v0.2.0', '0.1.99')).toBe(1);
    expect(compareSemver('1.0.0', '0.99.99')).toBe(1);
    expect(compareSemver('v0.1.23', '0.1.23')).toBe(0);
    expect(compareSemver('0.1.22', '0.1.23')).toBe(-1);
  });

  it('ranks stable releases above pre-releases of the same version', () => {
    expect(compareSemver('0.2.0', '0.2.0-beta.1')).toBe(1);
    expect(compareSemver('0.2.0-beta.1', '0.2.0')).toBe(-1);
    expect(compareSemver('0.2.0-beta.2', '0.2.0-beta.1')).toBe(1);
  });
});

describe('update dialog & ad slot state', () => {
  it('provides clean default 16:9 ad slot config and WeChat contact', () => {
    expect(UPDATE_DIALOG_AD.imageUrl).toBe('');
    expect(UPDATE_DIALOG_AD.linkUrl).toBe('');
    expect(AD_CONTACT_WECHAT).toBe('ShibaPPT');
  });

  it('opens, skips, clears skipped version, and blocks closing while actively installing', () => {
    setState({ update: { state: 'available', version: '0.1.32' }, updateDialogOpen: false, skippedUpdateVersion: null });
    openUpdateDialog();
    expect(getState().updateDialogOpen).toBe(true);

    // 正在安装时阻止关闭弹窗
    setState({ update: { state: 'installing', version: '0.1.32', progress: 0.4 } });
    closeUpdateDialog();
    expect(getState().updateDialogOpen).toBe(true);

    // 回到 available 状态后可跳过并关闭
    setState({ update: { state: 'available', version: '0.1.32' } });
    skipUpdateVersion('0.1.32');
    expect(getState().skippedUpdateVersion).toBe('0.1.32');
    expect(getState().updateDialogOpen).toBe(false);

    clearSkippedUpdateVersion();
    expect(getState().skippedUpdateVersion).toBeNull();
  });
});
