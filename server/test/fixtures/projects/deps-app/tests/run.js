const assert = require('node:assert');
const { loud } = require('../lib/loud.js');
assert.equal(loud('hi'), 'HI');
if (process.env.EXPECT_TZ) assert.equal(process.env.TZ, process.env.EXPECT_TZ);
console.log('ok');
