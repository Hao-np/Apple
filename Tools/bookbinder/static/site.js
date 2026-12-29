/**
 * Book工坊站点交互（风格与逻辑参考 haonp.top）
 *   1. 导航高亮：根据滚动位置同步 nav .active 与 aria-current
 *   2. 打字机效果：循环展示支持的功能关键词
 *   3. 页脚计时器：实时显示从建站日期至今的天/时/分/秒
 *   4. FAB 由独立 fab-button.js 负责（返回顶部 / 切换日间·夜间主题）
 */
(() => {
  'use strict';

  /* ========================================================================
     可配置项
     ======================================================================== */
  const ROLES = ['章节原稿', 'EPUB 导入', '封面与图标', '报刊杂志封面', '关于 · 官网'];
  const TYPING_DELAY = 100;
  const ERASING_DELAY = 50;
  const NEW_TEXT_DELAY = 2000;
  const NAV_CLICK_LOCK_MS = 700;
  const ACTIVATION_RATIO = 0.4;

  /** 建站时间（页脚计时用，可直接改成你的日期；月份从 0 开始） */
  const START_DATE = new Date(2026, 11, 25, 0, 0, 0);

  /* ========================================================================
     1. 导航高亮
     ======================================================================== */
  function initNavHighlight() {
    const navLinks = Array.from(document.querySelectorAll('nav ul li a'));
    if (navLinks.length === 0) return;

    const sections = [];
    let lockUntil = 0;
    let lockedLink = null;
    let scrollTicking = false;

    function buildSectionsMap() {
      sections.length = 0;
      navLinks.forEach((link) => {
        const hash = link.getAttribute('href');
        if (!hash || hash === '#') return;
        const el = document.querySelector(hash);
        if (el) sections.push({ el, link });
      });
    }

    function setActive(link) {
      navLinks.forEach((item) => {
        const isActive = item === link;
        item.classList.toggle('active', isActive);
        if (isActive) {
          item.setAttribute('aria-current', 'page');
        } else {
          item.removeAttribute('aria-current');
        }
      });
    }

    function resolveCurrentLink() {
      if (sections.length === 0) return null;
      const offset = window.innerHeight * ACTIVATION_RATIO;
      let current = sections[0].link;
      for (const section of sections) {
        if (section.el.getBoundingClientRect().top <= offset) {
          current = section.link;
        }
      }
      const reachedBottom =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      if (reachedBottom) {
        current = sections[sections.length - 1].link;
      }
      return current;
    }

    function updateActive() {
      if (Date.now() < lockUntil && lockedLink) {
        setActive(lockedLink);
        return;
      }
      setActive(resolveCurrentLink());
    }

    navLinks.forEach((link) => {
      link.addEventListener('click', () => {
        lockedLink = link;
        lockUntil = Date.now() + NAV_CLICK_LOCK_MS;
        setActive(link);
      });
    });

    window.addEventListener('scroll', () => {
      if (scrollTicking) return;
      scrollTicking = true;
      requestAnimationFrame(() => {
        updateActive();
        scrollTicking = false;
      });
    }, { passive: true });

    window.addEventListener('resize', () => {
      buildSectionsMap();
      updateActive();
    });

    buildSectionsMap();
    updateActive();
  }

  /* ========================================================================
     2. 打字机效果
     ======================================================================== */
  function initTypewriter() {
    const typedElement = document.querySelector('.typed');
    if (!typedElement || ROLES.length === 0) return;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      typedElement.textContent = ROLES[0];
      return;
    }

    let roleIndex = 0;
    let charIndex = 0;
    let isDeleting = false;
    let timerId = null;

    function scheduleTick() {
      const currentRole = ROLES[roleIndex];
      let delay;

      if (isDeleting) {
        charIndex -= 1;
        delay = ERASING_DELAY;
      } else {
        charIndex += 1;
        delay = TYPING_DELAY;
      }
      typedElement.textContent = currentRole.slice(0, charIndex);

      if (!isDeleting && charIndex === currentRole.length) {
        isDeleting = true;
        delay = NEW_TEXT_DELAY;
      } else if (isDeleting && charIndex === 0) {
        isDeleting = false;
        roleIndex = (roleIndex + 1) % ROLES.length;
        delay = TYPING_DELAY;
      }

      timerId = window.setTimeout(scheduleTick, delay);
    }

    function syncVisibility() {
      if (document.hidden) {
        window.clearTimeout(timerId);
        timerId = null;
      } else if (timerId === null) {
        scheduleTick();
      }
    }

    document.addEventListener('visibilitychange', syncVisibility);
    timerId = window.setTimeout(scheduleTick, NEW_TEXT_DELAY);
  }

  /* ========================================================================
     3. 页脚站点计时器
     ======================================================================== */
  function initSiteTimer() {
    const fields = {
      days: document.getElementById('days'),
      hours: document.getElementById('hours'),
      minutes: document.getElementById('minutes'),
      seconds: document.getElementById('seconds')
    };
    if (Object.values(fields).some((el) => !el)) return;

    const pad = (value) => String(value).padStart(2, '0');

    function updateTimer() {
      const diff = Math.max(0, Date.now() - START_DATE.getTime());
      const oneDay = 24 * 60 * 60 * 1000;
      const oneHour = 60 * 60 * 1000;
      const oneMinute = 60 * 1000;

      fields.days.textContent = String(Math.floor(diff / oneDay));
      fields.hours.textContent = pad(Math.floor((diff % oneDay) / oneHour));
      fields.minutes.textContent = pad(Math.floor((diff % oneHour) / oneMinute));
      fields.seconds.textContent = pad(Math.floor((diff % oneMinute) / 1000));
    }

    updateTimer();
    window.setInterval(updateTimer, 1000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) updateTimer();
    });
  }

  /* ========================================================================
     统一初始化
     ======================================================================== */
  function init() {
    initNavHighlight();
    initTypewriter();
    initSiteTimer();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
