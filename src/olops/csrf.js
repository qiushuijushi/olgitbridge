module.exports = function csrf(html) {
    if (typeof html !== 'string') throw new Error('Invalid Overleaf page');
    const token = /<meta\s+name="ol-csrfToken"\s+content="([^"]+)"/i.exec(html)
        || /<input\s+name="_csrf"\s+type="hidden"\s+value="([^"]+)"/i.exec(html);
    if (!token) throw new Error('Missing Overleaf CSRF token');
    return token[1];
};
