import React, { useEffect, useState } from 'react';
import { subscribeToToasts, type ToastMessage } from '../utils/toast';
import './Toaster.css';

const VISIBLE_MS = { success: 3000, info: 4000, error: 7000 } as const;
const MAX_TOASTS = 3;

/** Displays messages from showToast(); mounted once in the app shell. */
export const Toaster: React.FC = () => {
    const [toasts, setToasts] = useState<ToastMessage[]>([]);

    useEffect(() => {
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const unsubscribe = subscribeToToasts(toast => {
            setToasts(prev => [...prev, toast].slice(-MAX_TOASTS));
            const timer = setTimeout(() => {
                timers.delete(timer);
                setToasts(prev => prev.filter(t => t.id !== toast.id));
            }, VISIBLE_MS[toast.kind]);
            timers.add(timer);
        });
        return () => {
            unsubscribe();
            timers.forEach(clearTimeout);
        };
    }, []);

    if (toasts.length === 0) return null;
    return (
        <div className="toaster">
            {toasts.map(toast => (
                <div key={toast.id} className={`toast toast--${toast.kind}`}>
                    <span className="toast__text">{toast.text}</span>
                    <button
                        className="toast__close"
                        onClick={() => setToasts(prev => prev.filter(t => t.id !== toast.id))}
                        aria-label="Dismiss message"
                    >
                        ×
                    </button>
                </div>
            ))}
        </div>
    );
};
