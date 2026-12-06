import { ApiProperty } from '@nestjs/swagger';

export class LegalSectionDto {
  @ApiProperty() heading: string;
  @ApiProperty() body: string;
}

export class LegalDocumentDto {
  @ApiProperty({ enum: ['terms', 'privacy', 'content', 'refund'] }) key: string;
  @ApiProperty() title: string;
  @ApiProperty({ example: '2026-09-01', description: 'Date of the last wording change (YYYY-MM-DD)' }) updatedAt: string;
  @ApiProperty({ type: [LegalSectionDto] }) sections: LegalSectionDto[];
  @ApiProperty({ description: 'Markdown source of the whole document (render safely: no raw HTML)' }) markdown: string;
  @ApiProperty({ description: 'true when the owner has edited this document in the admin panel' }) edited: boolean;
  @ApiProperty({ description: 'Edit counter, 0 = built-in text' }) version: number;
}
