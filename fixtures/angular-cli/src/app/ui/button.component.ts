import { Component } from '@angular/core';

@Component({
  selector: 'ui-button',
  template: '<button class="btn" data-testid="filter-apply"><ng-content /></button>',
})
export class ButtonComponent {}
