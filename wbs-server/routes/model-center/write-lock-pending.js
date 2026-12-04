'use strict';

// C7 退役八条锁外写旧路径。真实待入锁名单为空。
const PENDING = [
];

module.exports = Object.freeze(PENDING.map((e) => Object.freeze({ ...e })));
