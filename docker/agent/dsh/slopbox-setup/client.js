// Browser half: strips the sidebar to the brand and auto-opens Settings > Models
// during `slopbox setup`. Injected via the DSH client module loader.
window.__ModuleLoader__.load({
  id: '@slopbox/dsh-setup',
  factory(require) {
    const React = require('react')

    // Hide the sidebar chrome except the brand row and the bottom-left
    // Settings trigger, plus the conversation surface and its header's
    // top-right corner. The scroll region stays mounted as an empty flex
    // spacer so the foot area — and its settings launcher — stays pinned to
    // the bottom; only the additive footer-action seat above it is hidden.
    // Targets the stable data attribute on the collapse toggle plus the
    // readable CSS-module class-name suffixes this build preserves (the same
    // technique slopbox-branding uses).
    const SETUP_CSS = `
      [data-sidebar-toggle],
      [class*="newSessionRow"],
      [class*="panelList"],
      [class*="regionArea"],
      [class*="scrollFade"],
      [class*="footArea"] > [class*="footerActions"],
      [data-conversation-content],
      [data-conversation-header-corner] { display: none !important; }

      /* In the Models add card keep only the "Custom model API" segment: hide
         the catalog ("Third-party model provider") tab and stretch the sliding
         indicator across the one remaining segment. The tab ids end in the
         option values -catalog / -custom, so they are locale-independent. */
      [role="tab"][id$="-catalog"] { display: none !important; }
      [role="tablist"]:has([id$="-custom"]) {
        --dsh-segment-count: 1 !important;
        --dsh-segment-index: 0 !important;
      }
    `

    // The settings shell runs first-run onboarding on a blank main session —
    // exactly the fresh-home state `slopbox setup` boots into. Opening the
    // Settings panel from the `settings.launcher` seat on mount races that
    // coordinator: the shell closes the panel the instant an onboarding step
    // appears. So instead register one final onboarding step that opens the
    // Models section directly through the coordinator's own `openSection`,
    // then completes itself. The setup patch suppresses the two shipped steps
    // (welcome notice + DeepSeek credential), so they complete without
    // painting, and this step opens Settings > Models with no open/close flicker.
    function SetupStep({openSection, complete}) {
      const done = React.useRef(false)
      React.useEffect(() => {
        if (done.current) return
        done.current = true
        openSection('models')
        complete()
      }, [openSection, complete])
      return null
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const node = document.createElement('style')
        node.dataset.slopboxSetup = ''
        node.textContent = SETUP_CSS
        document.head.appendChild(node)

        ctx.effect(() => () => { node.remove() })

        // The Models add card defaults to the catalog segment every time it
        // opens, and CSS can hide that segment but cannot move React's
        // selected mode. Auto-click the "Custom model API" segment whenever it
        // mounts so its panel is the one shown. Each mounted node is clicked
        // at most once; a reopened card creates a new node and is handled again.
        const clicked = new WeakSet()
        const pickCustom = () => {
          for (const tab of document.querySelectorAll('[role="tab"][id$="-custom"]')) {
            if (clicked.has(tab)) continue
            clicked.add(tab)
            if (tab.getAttribute('aria-selected') !== 'true') tab.click()
          }
        }
        const observer = new MutationObserver(pickCustom)
        observer.observe(document.body, {childList: true, subtree: true})
        pickCustom()

        ctx.effect(() => () => { observer.disconnect() })

        ctx.slots.inject('settings.onboarding', () =>
          ctx.slots.register(
            {name: 'settings.onboarding', id: 'slopbox-setup', order: 100},
            SetupStep
          ))
      }
    }
  }
})
