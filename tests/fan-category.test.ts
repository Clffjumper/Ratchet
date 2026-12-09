import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fanCategory} from '../server/hazards.js';

test('a fan is filed as Electrical when a model calls it Mechanical, Carpentry, Furniture or Other', () => {
 for(const wrong of ['Mechanical','Carpentry','Furniture','Other'])assert.equal(fanCategory(wrong,'The ceiling fan is not working.'),'Electrical');
});
test('the photo description alone is enough', () => {
 assert.equal(fanCategory('Mechanical','Problem in classroom. Something is wrong here. Ceiling fan blades'),'Electrical');
});
test('other categories and exhaust fans are left alone', () => {
 assert.equal(fanCategory('Plumbing','The fan near the tap is noisy.'),'Plumbing');
 assert.equal(fanCategory('Civil / Structural','crack near the fan'),'Civil / Structural');
 assert.equal(fanCategory('Mechanical','The exhaust fan in the workshop is noisy.'),'Mechanical');
 assert.equal(fanCategory('Carpentry','The door is stuck.'),'Carpentry');
});

import {normalizeCategory,modelCategory} from '../server/validation.js';
test('a model category that is not on the list is mapped instead of rejected', () => {
 assert.equal(normalizeCategory('electrical'),'Electrical');
 assert.equal(normalizeCategory('Electrical Appliance Repair'),'Electrical');
 assert.equal(normalizeCategory('Furniture repair'),'Furniture');
 assert.equal(normalizeCategory('Water supply'),'Plumbing');
 assert.equal(normalizeCategory('something unknown'),'Other');
 assert.equal(normalizeCategory(42),42);
 assert.equal(modelCategory.parse('Bench repair'),'Furniture');
 assert.equal(modelCategory.parse('Fans'),'Electrical');
});
