import { Component } from '@angular/core';
import { ButtonComponent } from './ui/button.component';
import { CardComponent } from './ui/card.component';

@Component({
  selector: 'filter-panel',
  imports: [ButtonComponent, CardComponent],
  templateUrl: './filter-panel.component.html',
})
export class FilterPanelComponent {
  show = true;
}
