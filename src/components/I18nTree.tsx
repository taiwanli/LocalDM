import { Children, cloneElement, isValidElement, type ReactNode } from 'react';
import { translate } from '@shared/i18n';
import { getUiLanguage } from '../i18n';

const ATTRS = ['placeholder', 'title', 'aria-label'] as const;

/**
 * Runtime translation pass for static JSX text and the few translatable attributes.
 * Strings missing from the dictionary are returned unchanged, so user data
 * (filenames, URLs, error messages) passes through untouched in practice.
 */
export function translateTree(node: ReactNode): ReactNode {
  if (typeof node === 'string') {
    return translate(node, getUiLanguage());
  }
  if (Array.isArray(node)) {
    return Children.map(node, (child) => translateTree(child));
  }
  if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    let changed = false;
    const nextProps: Record<string, unknown> = {};
    for (const key of ATTRS) {
      const value = props[key];
      if (typeof value === 'string' && value) {
        const translated = translate(value, getUiLanguage());
        if (translated !== value) {
          nextProps[key] = translated;
          changed = true;
        }
      }
    }
    const children = props.children as ReactNode;
    const nextChildren = translateTree(children);
    if (nextChildren !== children) changed = true;
    if (!changed) return node;
    return cloneElement(node, nextProps, nextChildren);
  }
  return node;
}

/** Wraps a subtree so static Chinese JSX text/attributes follow the active UI language. */
export function I18nTree({ children }: { children: ReactNode }) {
  return <>{translateTree(children)}</>;
}