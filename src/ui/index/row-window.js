// A fixed-height list owns two spacers and the mounted interval [start,end).
// Rotation only moves rows that have left the window. Offscreen jumps reuse
// the same nodes but always rebind the data and action targets.
function mountRowWindow(list, { start, end, count, height, previous, spacer, create, bind }) {
  if (!list.firstElementChild?.classList.contains(spacer)) {
    list.replaceChildren();
    const head = document.createElement('div');
    head.className = spacer;
    list.append(head,head.cloneNode());
    previous = null;
  }
  const head = list.firstElementChild, tail = list.lastElementChild;
  const overlap = previous && start < previous.end && end > previous.start &&
    list.childElementCount === previous.end - previous.start + 2;
  if (overlap) {
    for (let i = previous.start; i < start; i++) tail.before(head.nextElementSibling);
    for (let i = previous.start; i > start; i--) {
      const reuse = previous.end - (previous.start - i) > end;
      head.after(reuse ? tail.previousElementSibling : create());
    }
  }
  while (list.childElementCount > end - start + 2) tail.previousElementSibling.remove();
  while (list.childElementCount < end - start + 2) tail.before(create());
  let row = head.nextElementSibling;
  for (let index = start; index < end; index++, row = row.nextElementSibling) {
    if (!overlap || index < previous.start || index >= previous.end) bind(row,index);
  }
  head.style.height = start * height + 'px';
  tail.style.height = (count - end) * height + 'px';
}
