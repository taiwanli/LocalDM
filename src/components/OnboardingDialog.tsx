import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  downloadDir: string;
  extensionPath?: string;
  onOpenAdd: () => void;
  onOpenSettings: () => void;
  onDismiss: () => void;
}

/** First-run card: download dir + one primary action; everything else later. */
export function OnboardingDialog({
  downloadDir,
  extensionPath,
  onOpenAdd,
  onOpenSettings,
  onDismiss,
}: Props) {
  return (
    <DialogShell
      title="欢迎使用 LocalDM"
      subtitle="默认已按「Range + 限流自适应」就绪，粘贴一条下载链接即可开始。"
      icon={<Icon name="sparkles" size={19} />}
      width={540}
      maxHeight="min(86vh, 640px)"
      onClose={onDismiss}
      footer={
        <>
          <AppButton variant="glass" size="md" icon={<Icon name="settings" size={14} />} onClick={onOpenSettings}>
            打开设置
          </AppButton>
          <AppButton variant="glass" size="md" onClick={onDismiss}>
            先逛逛
          </AppButton>
          <AppButton
            variant="primary"
            size="md"
            icon={<Icon name="add" size={15} />}
            onClick={onOpenAdd}
          >
            添加链接开始下载
          </AppButton>
        </>
      }
    >
      <div className="onboarding">
        <div className="onboarding-dir ldm-card">
          <span className="onboarding-k">默认下载目录</span>
          <span className="onboarding-v mono">{downloadDir}</span>
        </div>

        <div className="onboarding-tips ldm-card">
          <div className="onboarding-tip">
            <span className="onboarding-tip-icon" aria-hidden="true">
              <Icon name="sparkles" size={15} />
            </span>
            <div>
              <strong>浏览器扩展（可选）</strong>
              <p>在「设置 / 关于」里查看扩展目录，然后在 Chrome 开发者模式中加载已解压扩展。</p>
              {extensionPath ? <p className="mono onboarding-path">当前扩展目录：{extensionPath}</p> : null}
            </div>
          </div>
          <div className="onboarding-tip">
            <span className="onboarding-tip-icon" aria-hidden="true">
              <Icon name="settings" size={15} />
            </span>
            <div>
              <strong>更多选项稍后配置</strong>
              <p>代理、BT、API 托管、定时下载与外观都可以在「设置」中调整。</p>
            </div>
          </div>
        </div>
      </div>
    </DialogShell>
  );
}