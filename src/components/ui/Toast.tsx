import { AnimatePresence, motion } from 'motion/react';
import { Icon } from './Icon';

export interface NoticeMessage {
  id: number;
  text: string;
  error?: boolean;
}

interface ToastProps {
  notice: NoticeMessage | null;
}

export function Toast({ notice }: ToastProps) {
  return (
    <AnimatePresence>
      {notice && (
        <motion.div
          key={notice.id}
          className={`app-toast glass-chrome${notice.error ? ' is-error' : ''}`}
          role="status"
          initial={{ opacity: 0, y: 10, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.98 }}
          transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.8 }}
        >
          <span className="app-toast-icon">
            <Icon name={notice.error ? 'alert' : 'check'} size={15} />
          </span>
          <span className="app-toast-text">{notice.text}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}