export const featureMap = {
    setwelcome: { key: 'welcome', label: 'Welcome message' },
    setantilink: { key: 'antilink', label: 'Anti-link' },
    setmute: { key: 'mute', label: 'Mute group' },
    setcaptcha: { key: 'captcha', label: 'Captcha join' },
    setautodl: { key: 'autodl', label: 'Auto download' },
    setantispam: { key: 'antispam', label: 'Anti-spam (flood)' },
    setantitagsw: { key: 'antitagsw', label: 'Anti tag-all' },
    setantitoxic: { key: 'antitoxic', label: 'Anti-toxic words' },
    setantidelete: { key: 'antidelete', label: 'Anti-delete' },
    setanticall: { key: 'anticall', label: 'Anti-call' },
    setantiforward: { key: 'antiforward', label: 'Anti-forward' },
    setantimedia: { key: 'antimedia', label: 'Anti-media (admins only)' }
};

export const activeFeatures = grp =>
    Object.values(featureMap)
        .filter(f => grp?.[f.key])
        .map(f => f.label);
