const FILE_SEARCH_TYPE_EXTENSIONS = Object.freeze({
  image: new Set(['jpg', 'jpeg', 'jpe', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'ico', 'svg', 'heic', 'heif', 'avif', 'dng', 'raw', 'cr2', 'nef', 'arw']),
  video: new Set(['mp4', 'm4v', 'mkv', 'mov', 'avi', 'wmv', 'flv', 'webm', 'mpeg', 'mpg', 'm2ts', 'mts', 'ts', '3gp', 'rm', 'rmvb', 'vob', 'ogv']),
  audio: new Set(['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'oga', 'wma', 'ape', 'opus', 'aiff', 'aif', 'amr', 'mid', 'midi', 'alac']),
  document: new Set(['txt', 'md', 'markdown', 'rtf', 'pdf', 'doc', 'docx', 'docm', 'dot', 'dotx', 'dotm', 'odt', 'ott', 'wps', 'xls', 'xlsx', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm', 'csv', 'ods', 'ots', 'et', 'ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'pot', 'potx', 'odp', 'otp', 'dps', 'pages', 'numbers', 'key', 'epub', 'mobi', 'azw', 'azw3', 'tex', 'xps', 'djvu', 'chm']),
});

if (typeof module === 'object' && module.exports) module.exports = FILE_SEARCH_TYPE_EXTENSIONS;
