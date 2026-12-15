const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

// Evaluate the outer string first: JS escaping can silently change the viewer script.
const source = fs.readFileSync(require.resolve('../main.js'), 'utf8');
const line = source.split('\n').find(s => s.includes('const html=') && s.includes('function upgradeInitial'));
const pin = size => 'https://i.pinimg.com/' + size + '/ab/cd/photo.jpg?q=1';
const html = vm.runInNewContext(line + '\nhtml', {
  palette: ['black','gray'], escaped: pin('236x'), feedJson: '[]'
});
const script = html.split('<script>')[1].split('</script>')[0];
const img = {src:pin('236x'), naturalWidth:236, naturalHeight:300, style:{}, addEventListener(){}};
const requests = [];
const context = {
  URL, performance, setTimeout, clearTimeout, innerWidth:1920, innerHeight:1080,
  document:{getElementById:()=>({dataset:{}}),querySelector:()=>img,addEventListener(){}},
  window:{addEventListener(){}},
  Image:class {
    set src(url){
      requests.push(url);
      this.url=url;
      this.naturalWidth=Number(url.split('/')[3].split('x')[0]) || 1600;
      queueMicrotask(()=>context.fail.has(url) ? this.onerror() : this.onload());
    }
    get src(){return this.url}
  },
  fail:new Set()
};
vm.runInNewContext(script, context);
const tick = () => new Promise(resolve=>setImmediate(resolve));
(async()=>{
  await tick();
  assert.equal(img.src,pin('originals'),'initial preview should upgrade');
  context.fail.add(pin('originals'));
  requests.length=0;
  context.appendFeed([pin('474x')]);
  await tick();
  context.advance();
  await tick();
  assert.deepEqual(requests,[pin('originals'),pin('736x')]);
  assert.equal(img.src,pin('736x'));
  context.fail.add(pin('736x'));
  assert.equal((await context.loadBest(pin('236x'))).src,pin('236x'));
  context.fail.clear();
  context.fail.add(pin('originals'));
  assert.equal((await context.loadBest(pin('1200x'))).src,pin('1200x'));
  assert.deepEqual([...context.candidates('https://example.org/236x/a.jpg')],['https://example.org/236x/a.jpg']);
  console.log('Pinterest viewer resolution checks passed');
})().catch(err=>{console.error(err);process.exitCode=1});
