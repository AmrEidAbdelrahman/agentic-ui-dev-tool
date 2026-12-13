import { Component } from '@angular/core';

@Component({
  selector: 'ui-card',
  template: '<div class="card" data-testid="card"><ng-content /></div>',
})
export class CardComponent {}
