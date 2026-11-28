import { useState, useRef } from 'react';
import { useModal } from '../../hooks/useModal';
import { useApp } from '../../contexts/AppContext';
import './ApiKeyModal.css';

interface ApiKeyModalProps {
    isOpen: boolean;
    onClose: () => void;
}

export const ApiKeyModal: React.FC<ApiKeyModalProps> = ({ isOpen, onClose }) => {
    const { customApiKey, setCustomApiKey } = useApp();
    const [apiKey, setApiKey] = useState(customApiKey || '');
    const [showInstructions, setShowInstructions] = useState(false);
    const [showKey, setShowKey] = useState(false);
    const modalRef = useRef<HTMLDivElement>(null);

    const requestClose = useModal(isOpen, modalRef, onClose);

    const handleSave = () => {
        if (apiKey.trim()) {
            setCustomApiKey(apiKey.trim());
            onClose();
        }
    };

    const handleRemove = () => {
        setCustomApiKey(null);
        setApiKey('');
        onClose();
    };

    if (!isOpen) return null;

    return (
        <div className="modal-backdrop" onClick={requestClose}>
            <div
                ref={modalRef}
                className="modal-container api-key-modal"
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="api-key-modal-title"
            >
                <header className="modal-header">
                    <h2 id="api-key-modal-title" className="modal-title">
                        🔑 Custom API Key
                    </h2>
                    <button className="modal-close" onClick={onClose} aria-label="Close">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                            <path d="M18 6L6 18M6 6L18 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                        </svg>
                    </button>
                </header>

                <div className="modal-body">
                    <p className="modal-description">
                        Use your own Google Gemini API key to translate without the daily free limit. Your key is saved in this browser and sent to our server with each translation, which uses it to call Google. It is not saved on our server. Google's own limits for your key still apply.
                    </p>

                    <div className="form-group">
                        <label htmlFor="api-key-input" className="form-label">
                            Google Gemini API Key
                        </label>
                        <div className="api-key-modal__input-row">
                            <input
                                id="api-key-input"
                                type={showKey ? 'text' : 'password'}
                                className="form-input"
                                value={apiKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        handleSave();
                                    }
                                }}
                                placeholder="Enter your API key..."
                                autoComplete="off"
                                spellCheck={false}
                            />
                            <button
                                type="button"
                                className="api-key-modal__reveal"
                                onClick={() => setShowKey(v => !v)}
                                aria-pressed={showKey}
                                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                            >
                                {showKey ? 'Hide' : 'Show'}
                            </button>
                        </div>
                    </div>

                    <button
                        className="instructions-toggle"
                        onClick={() => setShowInstructions(!showInstructions)}
                        aria-expanded={showInstructions}
                    >
                        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                            <path d="M10 2C5.58 2 2 5.58 2 10C2 14.42 5.58 18 10 18C14.42 18 18 14.42 18 10C18 5.58 14.42 2 10 2ZM11 15H9V9H11V15ZM11 7H9V5H11V7Z" fill="currentColor" />
                        </svg>
                        {showInstructions ? 'Hide' : 'Show'} instructions
                    </button>

                    {showInstructions && (
                        <div className="instructions-panel">
                            <h3 className="instructions-title">How to get your API key:</h3>
                            <ol className="instructions-list">
                                <li>
                                    Visit{' '}
                                    <a
                                        href="https://aistudio.google.com/apikey"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="external-link"
                                    >
                                        Google AI Studio
                                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                            <path d="M12 8.66667V12.6667C12 13.0203 11.8595 13.3594 11.6095 13.6095C11.3594 13.8595 11.0203 14 10.6667 14H3.33333C2.97971 14 2.64057 13.8595 2.39052 13.6095C2.14048 13.3594 2 13.0203 2 12.6667V5.33333C2 4.97971 2.14048 4.64057 2.39052 4.39052C2.64057 4.14048 2.97971 4 3.33333 4H7.33333M10 2H14M14 2V6M14 2L6.66667 9.33333" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                                        </svg>
                                    </a>
                                </li>
                                <li>Sign in with your Google account</li>
                                <li>Click "Get API Key" or "Create API Key"</li>
                                <li>Copy the generated API key</li>
                                <li>Paste it in the field above and click "Save"</li>
                            </ol>
                            <div className="instructions-note">
                                <strong>Note:</strong> The API key is free to create and includes a generous free tier. Remove the key here at any time to delete it from this browser.
                            </div>
                        </div>
                    )}

                    <div className="modal-actions">
                        {customApiKey && (
                            <button type="button" className="button-danger" onClick={handleRemove}>
                                Remove Key
                            </button>
                        )}
                        <button type="button" className="button-secondary" onClick={onClose}>
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="button-primary"
                            onClick={handleSave}
                            disabled={!apiKey.trim()}
                        >
                            Save Key
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
