import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import Avatar from '../ui/Avatar.jsx';
import { commentService } from '../../services/index.js';

/**
 * Dropdown list for @username mention suggestions
 */
export function MentionDropdown({ query, onSelect, onClose }) {
  const [suggestions, setSuggestions] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dropdownRef = useRef(null);

  useEffect(() => {
    let isCancelled = false;
    const fetchSuggestions = async () => {
      setIsLoading(true);
      try {
        const res = await commentService.getMentionSuggestions(query);
        if (!isCancelled && res.data?.success) {
          setSuggestions(res.data.data?.suggestions || []);
          setSelectedIndex(0);
        }
      } catch (_err) {
        if (!isCancelled) setSuggestions([]);
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    };

    const debounceTimer = setTimeout(fetchSuggestions, 150);
    return () => {
      isCancelled = true;
      clearTimeout(debounceTimer);
    };
  }, [query]);

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!suggestions.length) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % suggestions.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        if (suggestions[selectedIndex]) {
          e.preventDefault();
          onSelect(suggestions[selectedIndex]);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [suggestions, selectedIndex, onSelect, onClose]);

  if (!isLoading && suggestions.length === 0) {
    return null;
  }

  return (
    <div
      ref={dropdownRef}
      className="absolute bottom-full mb-1 left-0 w-64 max-h-48 overflow-y-auto bg-sv-elevated border border-sv-border rounded-xl shadow-2xl p-1 z-50 flex flex-col gap-0.5 backdrop-blur-xl animate-fade-in"
    >
      <div className="px-2.5 py-1 text-[10px] font-semibold text-sv-text-subtle uppercase tracking-wider border-b border-sv-border/60">
        Suggested Users
      </div>

      {isLoading && (
        <div className="px-3 py-2 text-xs text-sv-text-subtle">Searching creators...</div>
      )}

      {suggestions.map((user, idx) => {
        const isSelected = idx === selectedIndex;
        return (
          <button
            key={user._id}
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelect(user);
            }}
            onMouseEnter={() => setSelectedIndex(idx)}
            className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
              isSelected ? 'bg-sv-subtle text-sv-text' : 'text-sv-text-secondary hover:bg-sv-subtle/70'
            }`}
          >
            <Avatar
              src={user.avatar?.url || user.avatar}
              name={user.displayName || user.username}
              size="xs"
            />
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-semibold text-sv-text truncate">
                {user.displayName || user.username}
              </span>
              <span className="text-[10px] text-sv-text-subtle truncate">
                @{user.username}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Parses and formats text containing @mentions into clickable channel links
 */
export function FormattedCommentText({ content }) {
  if (!content) return null;

  // Split by @username mention pattern
  const parts = content.split(/(@[a-zA-Z0-9_.-]{3,30})/g);

  return (
    <p className="text-xs text-sv-text-secondary leading-relaxed break-words whitespace-pre-wrap">
      {parts.map((part, index) => {
        if (part.startsWith('@') && part.length > 1) {
          const username = part.slice(1);
          return (
            <Link
              key={index}
              to={`/@${username}`}
              className="text-[#FF3038] font-semibold hover:underline bg-[#FF3038]/10 px-1 py-0.5 rounded text-[11px] inline-block mx-0.5"
              onClick={(e) => e.stopPropagation()}
            >
              {part}
            </Link>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </p>
  );
}
