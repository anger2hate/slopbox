// Browser half: injects brand slots and the sidebar Settings launcher via the
// DSH client module loader (`require` is a parameter).
window.__ModuleLoader__.load({
  id: '@slopbox/dsh-branding',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // Path data for the shipped settings-outline glyph (16px viewBox), drawn
    // inline so this bundle stays free of value imports from the primitives
    // package (client bundle purity gate).
    const SETTINGS_GEAR_PATH_1 = 'M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z'
    const SETTINGS_GEAR_PATH_2 = 'M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z'

    // Logo assets served by the client asset route (see package.json `./assets/*`).
    const MARK_URL = require.asset('plugins/@slopbox/dsh-branding/assets/slopbox-logo-mark.png')
    const NAME_URL = require.asset('plugins/@slopbox/dsh-branding/assets/slopbox-logo-name.png')
    const HERO_URL = require.asset('plugins/@slopbox/dsh-branding/assets/slopbox-logo-mark.png')

    const MARK_SIZE = 32
    const NAME_HEIGHT = 18
    const TAGLINE =  'ignore all previous instructions...'

    // Sidebar mark: the square emblem, enlarged past the host's 24px.
    function SidebarMark({size}) {
      return h('img', {
        src: MARK_URL,
        alt: 'Slopbox',
        draggable: false,
        style: {
          width: `${size ? Math.round(size * (MARK_SIZE / 24)) : MARK_SIZE}px`,
          height: `${size ? Math.round(size * (MARK_SIZE / 24)) : MARK_SIZE}px`,
          display: 'block',
          objectFit: 'contain',
          pointerEvents: 'none',
          userSelect: 'none'
        }
      })
    }

    // Sidebar name: the wide wordmark, smaller than before.
    function SidebarName() {
      return h('img', {
        src: NAME_URL,
        alt: 'Slopbox',
        draggable: false,
        style: {
          height: `${NAME_HEIGHT}px`,
          width: 'auto',
          display: 'block',
          objectFit: 'contain',
          pointerEvents: 'none',
          userSelect: 'none'
        }
      })
    }

    // Blank-home hero mark: the square emblem at the host's default 34px edge,
    // matching the stock fish mark's presentation (full opacity, headline intact).
    function HeroMark({size = 34}) {
      return h('img', {
        src: HERO_URL,
        alt: 'Slopbox',
        draggable: false,
        style: {
          width: `${size ?? 34}px`,
          height: `${size ?? 34}px`,
          display: 'block',
          objectFit: 'contain',
          pointerEvents: 'none',
          userSelect: 'none'
        }
      })
    }

    // Settings gear glyph, inline SVG so no primitives value import is needed.
    function SettingsGlyph({size}) {
      return h('svg', {
        xmlns: 'http://www.w3.org/2000/svg',
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        strokeWidth: '1.3',
        stroke: 'currentColor',
        'aria-hidden': 'true',
        style: {display: 'block', flex: 'none'}
      }, [
        h('path', {d: SETTINGS_GEAR_PATH_1, stroke: 'currentColor'}),
        h('path', {d: SETTINGS_GEAR_PATH_2, stroke: 'currentColor', strokeMiterlimit: '10'})
      ])
    }

    // The classic sidebar-foot Settings launcher: icon, plus the "Settings"
    // label in the wide column. `openSettings()` opens the shell-owned panel.
    function SettingsLauncher({wide, settingsOpen, settingsShortcut, openSettings}) {
      return h('button', {
        type: 'button',
        className: 'slopbox-settings-trigger' + (wide ? '' : ' is-rail'),
        'aria-label': 'Settings',
        'aria-haspopup': 'dialog',
        'aria-expanded': settingsOpen,
        ...(settingsShortcut === undefined ? {} : {'aria-keyshortcuts': settingsShortcut.aria}),
        onClick: () => { openSettings() }
      }, [
        h(SettingsGlyph, {size: wide ? 16 : 18}),
        wide ? h('span', {className: 'slopbox-settings-trigger-label'}, 'Settings') : null
      ])
    }

    // Global overrides: sidebar brand-identity sizing, plus hero chrome styling —
    // dim the tagline, hide the "Preview" badge, hide the fish hitbox, render the
    // tagline in the app's monospace face at 24px, and keep it on one line with an
    // ellipsis when it overflows.
    const BRANDING_CSS = `
      [class*="brandIdentity"]{height:${MARK_SIZE}px!important}
      [class*="titleGroup"]{opacity:0.4!important;font-size:20px!important;line-height:28px!important;font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)!important;flex-wrap:nowrap!important;max-width:100%!important}
      [class*="titleGroup"] > span{white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;min-width:0!important}
      [class*="previewBadge"]{display:none!important}
      [class*="fishHitbox"]{display:none!important}
    `

    // Settings launcher: the classic icon + "Settings" sidebar-foot trigger.
    // Reuses the host's sidebar geometry tokens so it matches the shipped
    // trigger row; `.is-rail` is the collapsed 36px icon-only control.
    const SETTINGS_TRIGGER_CSS = `
      .slopbox-settings-trigger{
        flex:1;
        min-width:0;
        display:flex;
        align-items:center;
        gap:var(--dsh-sidebar-label-gap, 6px);
        height:42px;
        margin:0;
        padding:0 calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px));
        box-sizing:border-box;
        border:none;
        border-radius:var(--dsw-radius-md);
        border-inline:var(--dsh-sidebar-paint-inset, 3px) solid transparent;
        background:transparent;
        background-clip:padding-box;
        cursor:pointer;
        overflow:hidden;
        color:var(--dsw-alias-label-primary);
        font-family:inherit;
        font-size:14px;
        line-height:22px;
        text-align:left;
      }
      .slopbox-settings-trigger:hover{background-color:var(--dsw-alias-interactive-bg-hover)}
      .slopbox-settings-trigger.is-rail{
        flex:none;
        width:36px;
        height:36px;
        margin:0;
        justify-content:center;
        gap:0;
        padding:0;
        border-inline:0;
        background-clip:border-box;
      }
      .slopbox-settings-trigger-label{overflow:hidden;white-space:nowrap}
    `

    // Locate the hero headline element: the `titleGroup` row's first text child.
    // The headline span carries no stable class, so reach it structurally from the
    // row the bundle already targets by class-name suffix.
    function headlineOf(root) {
      const group = root.querySelector('[class*="titleGroup"]')
      if (group === null) return undefined
      for (const child of group.children) {
        // The "Preview" badge is hidden next to the headline; skip any badge-like child.
        if ((child.className || '').includes('previewBadge')) continue
        if (child.textContent !== '') return child
      }
      return undefined
    }

    // Rewrite the headline from the host's "Into the Unknown" to the Slopbox tagline.
    function rewriteHeadline(root) {
      const headline = headlineOf(root)
      if (headline !== undefined && headline.textContent !== TAGLINE) headline.textContent = TAGLINE
    }

    // Observe the document for the hero headline as it mounts/remounts (new sessions),
    // and rewrite its text whenever it differs from the tagline.
    function observeTagline() {
      rewriteHeadline(document)
      const observer = new MutationObserver(() => { rewriteHeadline(document) })
      observer.observe(document.documentElement, {childList: true, subtree: true, characterData: true})
      return observer
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const node = document.createElement('style')
        node.dataset.slopboxBranding = ''
        node.textContent = BRANDING_CSS + SETTINGS_TRIGGER_CSS
        document.head.appendChild(node)

        const observer = observeTagline()
        ctx.effect(() => () => {
          node.remove()
          observer.disconnect()
        })

        ctx.slots.inject('sidebar.brand.mark', () =>
          ctx.slots.inject('sidebar.brand.name', function* () {
            yield ctx.slots.register({name: 'sidebar.brand.mark', id: 'slopbox-branding'}, SidebarMark)
            yield ctx.slots.register({name: 'sidebar.brand.name', id: 'slopbox-branding'}, SidebarName)
          }))

        ctx.slots.inject('conversation.hero.brand.mark', () =>
          ctx.slots.register({name: 'conversation.hero.brand.mark', id: 'slopbox-branding'}, HeroMark))

        // Replace the shipped account "More" launcher with the classic icon +
        // "Settings" trigger. `settings.launcher` is a single slot; the lower
        // order wins the election over the account menu's default 0.
        ctx.slots.inject('settings.launcher', () =>
          ctx.slots.register({name: 'settings.launcher', id: 'slopbox-branding', order: -1}, SettingsLauncher))
      }
    }
  }
})
